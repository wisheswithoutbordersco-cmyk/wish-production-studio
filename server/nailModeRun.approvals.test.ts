import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { buildDefaultNailModePlan, NAIL_MODE_MAIN_SHAPE_REVISION_INSTRUCTION, NAIL_MODE_ROSE_REVISION_DETAIL_INSTRUCTION, NAIL_MODE_SPIDER_LINE_ART_RETRY_INSTRUCTION } from "../shared/nailMode";
import type { NailModeRunState } from "../shared/nailMode";

const db = vi.hoisted(() => ({
  record: null as any,
  records: new Map<string, any>(),
  insert: vi.fn(),
  get: vi.fn(),
  latest: vi.fn(),
  update: vi.fn(),
}));
const storage = vi.hoisted(() => ({ getSource: vi.fn(), putSource: vi.fn(), getRevisionReference: vi.fn(), putRevisionReference: vi.fn(), putPage: vi.fn(), putPdf: vi.fn() }));
vi.mock("./nailModeStore", () => ({
  NailModeStoreError: class NailModeStoreError extends Error { statusCode = 503; },
  insertNailModeRunRecord: db.insert,
  getNailModeRunRecord: db.get,
  getLatestNailModeRunRecord: db.latest,
  updateNailModeRunRecord: db.update,
}));
vi.mock("./nailModePrivateStorage", () => ({
  getPrivateNailModeSourceImage: storage.getSource,
  getPrivateNailModeRevisionReference: storage.getRevisionReference,
  putPrivateNailModePagePng: storage.putPage,
  putPrivateNailModePdf: storage.putPdf,
  putPrivateNailModeRevisionReference: storage.putRevisionReference,
  putPrivateNailModeSourceImage: storage.putSource,
}));

import { ENV } from "./_core/env";
import { approveNailModeTask, createNailModeRun, forkNailModeMainShapeRevision, generateNailModeTaskAttempt, retrySpiderLineArtTask } from "./generators/nailMode";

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
async function prepareMainShapeRevisionSource(): Promise<NailModeRunState> {
  const defaults = buildDefaultNailModePlan();
  const plan = {
    ...defaults,
    steps: defaults.steps.map((step, index) => index === 1 ? {
      ...step,
      layerPrompt: "Apply only the approved flat antique ivory base color over the nail. Do not add an icon or top-coat shine.",
    } : index === 2 ? {
      ...step,
      instruction: "Place the oxblood rose in the center of the antique ivory nail.",
    } : step),
  };
  const run = await createNailModeRun({ approved: true, plan });
  const tasks = run.tasks.map((task, index) => {
    const version = index === 13 || index === 22 ? 2 : 1;
    return {
      ...task,
      status: "complete" as const,
      reviewApproved: index !== 25,
      attempts: 1,
      sourceVersion: version,
      imageUrl: `/api/nail-mode/runs/${run.id}/source/${index + 1}${version > 1 ? `?v=${version}` : ""}`,
      usage: [{ model: "gpt-image-2.6-sunburst", imageInputTokens: 1, textInputTokens: 2, imageOutputTokens: 3, estimatedCostUsd: 0.00012, recordedAt: "2026-12-12T00:00:00.000Z" }],
    };
  });
  const state: NailModeRunState = { ...run, status: "ready", tasks };
  const record = db.records.get(run.id);
  if (!record) throw new Error("Test source run record is missing.");
  record.state = state;
  db.record = record;
  return state;
}

describe("Nail Mode run approval gates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ENV.openaiApiKey = "unit-test-only";
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    storage.getSource.mockReset().mockResolvedValue(Buffer.from("approved-reference-image"));
    storage.putSource.mockReset().mockResolvedValue(undefined);
    storage.getRevisionReference.mockReset().mockResolvedValue(Buffer.from("private-rose-reference"));
    storage.putRevisionReference.mockReset().mockResolvedValue(undefined);
    storage.putPage.mockReset().mockResolvedValue(undefined);
    storage.putPdf.mockReset().mockResolvedValue(undefined);
    db.record = null;
    db.records.clear();
    db.insert.mockImplementation(async (id: string, state: any) => {
      const record = { state, activeTask: null, activeAt: null, activeToken: null, stopRequested: false };
      db.record = record;
      db.records.set(id, record);
    });
    db.get.mockImplementation(async (id: string) => db.records.get(id) ?? null);
    db.latest.mockImplementation(async () => db.record);
    db.update.mockImplementation(async (_id: string, patch: any, filters: any = {}) => {
      const record = db.records.get(_id);
      if (!record) return false;
      if (filters.stopRequested !== undefined && record.stopRequested !== filters.stopRequested) return false;
      if (filters.activeToken !== undefined && record.activeToken !== filters.activeToken) return false;
      if (filters.leaseAvailableBefore && record.activeTask !== null && (!record.activeAt || record.activeAt >= filters.leaseAvailableBefore)) return false;
      if (patch.state !== undefined) record.state = patch.state;
      if (patch.activeTask !== undefined) record.activeTask = patch.activeTask;
      if (patch.activeAt !== undefined) record.activeAt = patch.activeAt;
      if (patch.activeToken !== undefined) record.activeToken = patch.activeToken;
      if (patch.stopRequested !== undefined) record.stopRequested = patch.stopRequested;
      db.record = record;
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

  it("forks the rose revision through approved Base color, keeps later tasks pending, and uses the private supplied reference for task 24 only", async () => {
    const source = await prepareMainShapeRevisionSource();
    source.tasks[13].imageUrl = `/api/nail-mode/runs/${source.id}/source/14`;
    const originalSnapshot = JSON.parse(JSON.stringify(source));
    const referenceBytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 132, g: 18, b: 40 } } }).jpeg().toBuffer();

    const { run: fork, estimate } = await forkNailModeMainShapeRevision(source.id, referenceBytes, "image/jpeg");

    expect(fork.id).not.toBe(source.id);
    expect(fork.revision).toMatchObject({ kind: "main-shape-rose-reference", sourceRunId: source.id, referenceMimeType: "image/jpeg" });
    expect(fork.tasks.slice(0, 23).every(task => task.status === "complete" && task.reviewApproved)).toBe(true);
    expect(fork.tasks[22]).toMatchObject({ id: "step-base-color", sourceVersion: 2, reviewApproved: true });
    expect(fork.tasks.slice(23)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "step-main-shape", status: "pending", attempts: 0, reviewApproved: false, sourceVersion: undefined, usage: [] }),
      expect.objectContaining({ id: "step-detail", status: "pending", attempts: 0, reviewApproved: false, sourceVersion: undefined, usage: [] }),
      expect.objectContaining({ id: "step-top-coat", status: "pending", attempts: 0, reviewApproved: false, sourceVersion: undefined, usage: [] }),
    ]));
    expect(fork.plan.steps[2].instruction).toBe("Place the reference-matched rose in the center of the antique-ivory nail.");
    expect(fork.plan.steps[2].layerPrompt).toBe(NAIL_MODE_MAIN_SHAPE_REVISION_INSTRUCTION);
    expect(estimate).toMatchObject({ imageActions: 1, estimatedImageOutputCostUsd: 0.04707, estimateScope: expect.stringContaining("no retry") });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(storage.getSource).toHaveBeenCalledTimes(23);
    expect(storage.getSource).toHaveBeenCalledWith(source.id, 14, 2);
    expect(storage.getSource).toHaveBeenCalledWith(source.id, 23, 2);
    expect(storage.putSource).toHaveBeenCalledWith(fork.id, 14, expect.any(Buffer), 2);
    expect(storage.putSource).toHaveBeenCalledWith(fork.id, 23, expect.any(Buffer), 2);
    expect(storage.putRevisionReference).toHaveBeenCalledWith(fork.id, referenceBytes, "image/jpeg");
    expect(JSON.parse(JSON.stringify(db.records.get(source.id)?.state))).toEqual(originalSnapshot);

    queueImageResponse();
    const generated = await generateNailModeTaskAttempt(fork.id, 24);
    expect(storage.getSource).toHaveBeenLastCalledWith(fork.id, 23, 2);
    expect(storage.getRevisionReference).toHaveBeenCalledWith(fork.id, "image/jpeg");
    expect(fetchMock).toHaveBeenCalledOnce();
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get("prompt")).toContain("approved antique-ivory base-color nail");
    expect(form.get("prompt")).toContain("red/oxblood rose");
    expect(form.get("prompt")).toContain("deep-plum accents");
    expect(form.get("prompt")).toContain("no marks elsewhere on the nail or background");
    expect(form.get("prompt")).toContain("Do not add a top coat, gloss, shine");
    const images = form.getAll("image[]") as File[];
    expect(images).toHaveLength(2);
    expect(images.map(image => image.name)).toEqual(["previous-nail-step.png", "supplied-rose-visual-reference"]);
    expect(generated.tasks[23]).toMatchObject({ status: "complete", attempts: 1, reviewApproved: false, sourceVersion: 1 });
    expect(generated.tasks[24].status).toBe("pending");
    expect(generated.tasks[25].status).toBe("pending");
  });

  it("uses the approved rose-reference Detail prompt for task 25 after Main shape approval, while leaving Top coat pending", async () => {
    const source = await prepareMainShapeRevisionSource();
    const referenceBytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 132, g: 18, b: 40 } } }).jpeg().toBuffer();
    const { run: fork } = await forkNailModeMainShapeRevision(source.id, referenceBytes, "image/jpeg");

    queueImageResponse();
    const main = await generateNailModeTaskAttempt(fork.id, 24);
    expect(main.tasks[23]).toMatchObject({ status: "complete", reviewApproved: false, attempts: 1, sourceVersion: 1 });
    await approveNailModeTask(fork.id, 24);

    queueImageResponse();
    const detailed = await generateNailModeTaskAttempt(fork.id, 25);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const form = fetchMock.mock.calls[1][1].body as FormData;
    const prompt = String(form.get("prompt"));
    expect(prompt).toContain(NAIL_MODE_ROSE_REVISION_DETAIL_INSTRUCTION);
    expect(prompt).toContain("CURRENT STEP ONLY — Detail");
    expect(prompt).toContain("HARD EXCLUSIONS — not applied yet: top coat");
    expect(prompt).not.toContain("Preserve the antique ivory base, oxblood rose silhouette, stem, and leaves exactly");
    const images = form.getAll("image[]") as File[];
    expect(images.map(image => image.name)).toEqual(["previous-nail-step.png"]);
    expect(storage.getSource).toHaveBeenLastCalledWith(fork.id, 24, 1);
    expect(detailed.tasks[23]).toMatchObject({ status: "complete", reviewApproved: true, attempts: 1, sourceVersion: 1 });
    expect(detailed.tasks[24]).toMatchObject({ status: "complete", reviewApproved: false, attempts: 1, sourceVersion: 1 });
    expect(detailed.tasks[25]).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("keeps the approved plan's Detail instruction for non-revision runs", async () => {
    const run = await createNailModeRun({ approved: true, plan: buildDefaultNailModePlan() });
    markEarlierTasksApproved(run, 24);
    queueImageResponse();

    const detailed = await generateNailModeTaskAttempt(run.id, 25);

    const form = fetchMock.mock.calls[0][1].body as FormData;
    const prompt = String(form.get("prompt"));
    expect(prompt).toContain(run.plan.steps[3].layerPrompt);
    expect(prompt).not.toContain(NAIL_MODE_ROSE_REVISION_DETAIL_INSTRUCTION);
    expect(detailed.tasks[24]).toMatchObject({ status: "complete", reviewApproved: false, attempts: 1 });
  });

  it("aborts before writing a fork when an approved private source image is missing", async () => {
    const source = await prepareMainShapeRevisionSource();
    source.tasks[13].imageUrl = `/api/nail-mode/runs/${source.id}/source/14`;
    const originalSnapshot = JSON.parse(JSON.stringify(source));
    storage.getSource.mockImplementation(async (_runId: string, taskNumber: number) => {
      if (taskNumber === 14) throw new Error("Private storage returned HTTP 404.");
      return Buffer.from("approved-source-image");
    });
    const referenceBytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 132, g: 18, b: 40 } } }).jpeg().toBuffer();

    await expect(forkNailModeMainShapeRevision(source.id, referenceBytes, "image/jpeg")).rejects.toThrow(/task 14.*no revision fork was created/);

    expect(storage.getSource).toHaveBeenCalledTimes(14);
    expect(storage.putSource).not.toHaveBeenCalled();
    expect(storage.putRevisionReference).not.toHaveBeenCalled();
    expect(db.insert).toHaveBeenCalledOnce();
    expect(db.update).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(JSON.parse(JSON.stringify(db.records.get(source.id)?.state))).toEqual(originalSnapshot);
  });

  it("rejects unreadable references before locking or changing the source run", async () => {
    const source = await prepareMainShapeRevisionSource();
    await expect(forkNailModeMainShapeRevision(source.id, Buffer.from("not an image"), "image/jpeg")).rejects.toThrow(/not a readable image/);
    expect(db.update).not.toHaveBeenCalled();
    expect(db.insert).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not retry a failed Main shape revision without new authorization", async () => {
    const source = await prepareMainShapeRevisionSource();
    const referenceBytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#7a1028" } }).jpeg().toBuffer();
    const { run: fork } = await forkNailModeMainShapeRevision(source.id, referenceBytes, "image/jpeg");
    fetchMock.mockResolvedValueOnce(new Response("temporary image error", { status: 500 }));

    await expect(generateNailModeTaskAttempt(fork.id, 24)).rejects.toThrow(/failed after its only authorized image attempt/);
    await expect(generateNailModeTaskAttempt(fork.id, 24)).rejects.toThrow(/failed after its only authorized image attempt/);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(db.records.get(fork.id)?.state).toMatchObject({ status: "failed", tasks: expect.arrayContaining([expect.objectContaining({ id: "step-main-shape", attempts: 1, status: "failed" })]) });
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
