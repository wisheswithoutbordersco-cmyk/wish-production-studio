import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildDefaultNailModePlan, NAIL_MODE_SPIDER_LINE_ART_RETRY_INSTRUCTION } from "../shared/nailMode";
import type { NailModeRunState } from "../shared/nailMode";

const db = vi.hoisted(() => ({
  record: null as any,
  insert: vi.fn(),
  get: vi.fn(),
  latest: vi.fn(),
  update: vi.fn(),
}));
const storage = vi.hoisted(() => ({ getSource: vi.fn(), putSource: vi.fn(), putPage: vi.fn(), putPdf: vi.fn() }));
vi.mock("./nailModeStore", () => ({
  NailModeStoreError: class NailModeStoreError extends Error { statusCode = 503; },
  insertNailModeRunRecord: db.insert,
  getNailModeRunRecord: db.get,
  getLatestNailModeRunRecord: db.latest,
  updateNailModeRunRecord: db.update,
}));
vi.mock("./nailModePrivateStorage", () => ({
  getPrivateNailModeSourceImage: storage.getSource,
  putPrivateNailModePagePng: storage.putPage,
  putPrivateNailModePdf: storage.putPdf,
  putPrivateNailModeSourceImage: storage.putSource,
}));

import { ENV } from "./_core/env";
import { approveNailModeTask, createNailModeRun, generateNailModeTaskAttempt, retrySpiderLineArtTask } from "./generators/nailMode";

const originalOpenAiKey = ENV.openaiApiKey;
let fetchMock: ReturnType<typeof vi.fn>;
function markEarlierTasksApproved(run: NailModeRunState, endExclusive: number, versionOverrides: Record<number, number> = {}): void {
  db.record.state = {
    ...run,
    tasks: run.tasks.map((task, index) => index < endExclusive ? {
      ...task,
      status: "complete",
      reviewApproved: true,
      attempts: 1,
      sourceVersion: versionOverrides[index] ?? 1,
      imageUrl: `/api/nail-mode/runs/${run.id}/source/${index + 1}`,
    } : task),
  };
}
function queueImageResponse(): void {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
    data: [{ b64_json: Buffer.from("test-image-bytes").toString("base64") }],
    usage: { input_tokens: 9, output_tokens: 12 },
  }), { status: 200 }));
}
function prepareSpiderReviewRetry(run: NailModeRunState, sourceVersion = 1): void {
  markEarlierTasksApproved(run, 17, { 7: sourceVersion });
  const state = db.record.state as NailModeRunState;
  db.record.state = {
    ...state,
    status: "ready",
    tasks: state.tasks.map((task, index) => index === 17 ? {
      ...task,
      attempts: 1,
      status: "complete",
      reviewApproved: false,
      sourceVersion: 1,
      imageUrl: `/api/nail-mode/runs/${run.id}/source/18`,
      usage: [{ model: "gpt-image-2.6-sunburst", imageInputTokens: 0, textInputTokens: 0, imageOutputTokens: 0, estimatedCostUsd: 0.06176, recordedAt: "2026-12-12T00:00:00.000Z" }],
      error: undefined,
    } : task),
  };
}

describe("Nail Mode run approval gates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ENV.openaiApiKey = "unit-test-only";
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    storage.getSource.mockReset().mockResolvedValue(Buffer.from("approved-reference-image"));
    storage.putSource.mockReset().mockResolvedValue(undefined);
    storage.putPage.mockReset().mockResolvedValue(undefined);
    storage.putPdf.mockReset().mockResolvedValue(undefined);
    db.record = null;
    db.insert.mockImplementation(async (_id: string, state: any) => {
      db.record = { state, activeTask: null, activeAt: null, activeToken: null, stopRequested: false };
    });
    db.get.mockImplementation(async () => db.record);
    db.latest.mockImplementation(async () => db.record);
    db.update.mockImplementation(async (_id: string, patch: any, filters: any = {}) => {
      if (!db.record) return false;
      if (filters.stopRequested !== undefined && db.record.stopRequested !== filters.stopRequested) return false;
      if (filters.activeToken !== undefined && db.record.activeToken !== filters.activeToken) return false;
      if (filters.leaseAvailableBefore && db.record.activeTask !== null && (!db.record.activeAt || db.record.activeAt >= filters.leaseAvailableBefore)) return false;
      if (patch.state !== undefined) db.record.state = patch.state;
      if (patch.activeTask !== undefined) db.record.activeTask = patch.activeTask;
      if (patch.activeAt !== undefined) db.record.activeAt = patch.activeAt;
      if (patch.activeToken !== undefined) db.record.activeToken = patch.activeToken;
      if (patch.stopRequested !== undefined) db.record.stopRequested = patch.stopRequested;
      return true;
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); ENV.openaiApiKey = originalOpenAiKey; });

  it("requires explicit plan approval but saving the plan itself makes zero image requests", async () => {
    const plan = buildDefaultNailModePlan();
    await expect(createNailModeRun({ approved: false, plan })).rejects.toThrow(/Explicit plan approval/);
    expect(db.insert).not.toHaveBeenCalled();
    const run = await createNailModeRun({ approved: true, plan });
    expect(db.insert).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(run.status).toBe("ready");
    expect(run.tasks).toHaveLength(26);
    expect(run.tasks.every(task => task.status === "pending" && !task.reviewApproved && !task.imageUrl)).toBe(true);
  });

  it("does not approve an ungenerated image or unlock the next image until review approval is saved", async () => {
    const run = await createNailModeRun({ approved: true, plan: buildDefaultNailModePlan() });
    await expect(approveNailModeTask(run.id, 1)).rejects.toThrow(/Only a completed image can be approved/);
    db.record.state = {
      ...run,
      tasks: run.tasks.map((task, index) => index === 0 ? { ...task, status: "complete", imageUrl: `/api/nail-mode/runs/${run.id}/source/1`, sourceVersion: 1 } : task),
    };
    await expect(generateNailModeTaskAttempt(run.id, 2)).rejects.toThrow(/Approve the previous generated image/);
    expect(db.record.state.tasks[0].reviewApproved).toBe(false);
    await approveNailModeTask(run.id, 1);
    expect(db.record.state.tasks[0].reviewApproved).toBe(true);
    expect(db.record.state.tasks[1].status).toBe("pending");
    expect(db.record.state.tasks[1].reviewApproved).toBe(false);
  });

  it("does not overwrite an active generation lease with a concurrent image approval", async () => {
    const run = await createNailModeRun({ approved: true, plan: buildDefaultNailModePlan() });
    db.record.state = {
      ...run,
      tasks: run.tasks.map((task, index) => index === 0 ? { ...task, status: "complete", attempts: 1, sourceVersion: 1, imageUrl: `/api/nail-mode/runs/${run.id}/source/1` } : task),
    };
    const applyUpdate = db.update.getMockImplementation();
    if (!applyUpdate) throw new Error("The test update mock is unavailable.");
    db.update.mockImplementationOnce(async (id: string, patch: any, filters: any = {}) => {
      db.record.activeTask = 2;
      db.record.activeAt = new Date();
      return applyUpdate(id, patch, filters);
    });

    await expect(approveNailModeTask(run.id, 1)).rejects.toThrow(/run changed while this image was being approved/);
    expect(db.record.state.tasks[0].reviewApproved).toBe(false);
  });

  it("uses the approved full-color source's retry version for its matching line-art edit", async () => {
    const run = await createNailModeRun({ approved: true, plan: buildDefaultNailModePlan() });
    markEarlierTasksApproved(run, 11, { 1: 2 });
    queueImageResponse();
    const completed = await generateNailModeTaskAttempt(run.id, 12);
    expect(storage.getSource).toHaveBeenCalledWith(run.id, 2, 2);
    expect(storage.putSource).toHaveBeenCalledWith(run.id, 12, expect.any(Buffer), 1);
    expect(completed.tasks[11].status).toBe("complete");
    expect(completed.tasks[11].reviewApproved).toBe(false);
  });

  it("retries only Spider task 18 from approved source task 8, logs attempt 2, and leaves it for review", async () => {
    const run = await createNailModeRun({ approved: true, plan: buildDefaultNailModePlan() });
    prepareSpiderReviewRetry(run, 2);
    queueImageResponse();

    const completed = await retrySpiderLineArtTask(run.id, 18);

    expect(storage.getSource).toHaveBeenCalledWith(run.id, 8, 2);
    expect(storage.putSource).toHaveBeenCalledWith(run.id, 18, expect.any(Buffer), 2);
    expect(fetchMock).toHaveBeenCalledOnce();
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get("model")).toBe("gpt-image-2");
    expect(form.get("prompt")).toContain(NAIL_MODE_SPIDER_LINE_ART_RETRY_INSTRUCTION);
    expect(form.get("prompt")).toContain("Remove only the decorative scrollwork from the body");
    expect(completed.tasks[17]).toMatchObject({ status: "complete", attempts: 2, sourceVersion: 2, reviewApproved: false });
    expect(completed.tasks[17].imageUrl).toBe(`/api/nail-mode/runs/${run.id}/source/18?v=2`);
    expect(completed.tasks[17].usage).toHaveLength(2);
    expect(completed.tasks[17].usage[1].model).toBe("gpt-image-2");
    expect(completed.tasks[18].status).toBe("pending");
    expect(completed.status).toBe("ready");
  });

  it("rejects Spider revision unless task 18 is still unapproved and task 8 is approved", async () => {
    const run = await createNailModeRun({ approved: true, plan: buildDefaultNailModePlan() });
    prepareSpiderReviewRetry(run);
    db.record.state.tasks[7].reviewApproved = false;
    await expect(retrySpiderLineArtTask(run.id, 18)).rejects.toThrow(/Approve the matching full-color Spider source at task 8/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(storage.putSource).not.toHaveBeenCalled();

    db.record.state.tasks[7].reviewApproved = true;
    db.record.state.tasks[17].reviewApproved = true;
    await expect(retrySpiderLineArtTask(run.id, 18)).rejects.toThrow(/unapproved first line-art result/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves the original unapproved Spider image if its sole simplification retry fails", async () => {
    const run = await createNailModeRun({ approved: true, plan: buildDefaultNailModePlan() });
    prepareSpiderReviewRetry(run);
    fetchMock.mockResolvedValueOnce(new Response("temporary image error", { status: 500 }));

    await expect(retrySpiderLineArtTask(run.id, 18)).rejects.toThrow(/previous image remains saved for review/);

    const task = db.record.state.tasks[17];
    expect(task).toMatchObject({ status: "complete", attempts: 2, sourceVersion: 1, reviewApproved: false, imageUrl: `/api/nail-mode/runs/${run.id}/source/18` });
    expect(task.usage).toHaveLength(1);
    expect(task.error).toContain("Spider simplification retry failed");
    expect(storage.putSource).not.toHaveBeenCalled();
    expect(db.record.state.status).toBe("ready");
  });

  it("uses retry versions of both approved references when generating the main-shape step", async () => {
    const run = await createNailModeRun({ approved: true, plan: buildDefaultNailModePlan() });
    markEarlierTasksApproved(run, 23, { 1: 2, 22: 2 });
    queueImageResponse();
    const completed = await generateNailModeTaskAttempt(run.id, 24);
    expect(storage.getSource).toHaveBeenNthCalledWith(1, run.id, 23, 2);
    expect(storage.getSource).toHaveBeenNthCalledWith(2, run.id, 2, 2);
    expect(completed.tasks[23].status).toBe("complete");
  });

  it("records returned image usage even when saving the generated image privately fails", async () => {
    const run = await createNailModeRun({ approved: true, plan: buildDefaultNailModePlan() });
    queueImageResponse();
    storage.putSource.mockRejectedValueOnce(new Error("Private storage is temporarily unavailable."));
    await expect(generateNailModeTaskAttempt(run.id, 1)).rejects.toThrow(/Private storage is temporarily unavailable/);
    const task = db.record.state.tasks[0];
    expect(task.status).toBe("pending");
    expect(task.attempts).toBe(1);
    expect(task.usage).toHaveLength(1);
    expect(task.usage[0]).toMatchObject({ imageInputTokens: 0, textInputTokens: 9, imageOutputTokens: 12 });
  });
});
