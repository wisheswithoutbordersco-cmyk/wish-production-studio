import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildClownNo1MakeupMapPlan, type MakeupMapRunState } from "@shared/makeupMap";

const mocks = vi.hoisted(() => ({
  record: null as any,
  getRun: vi.fn(),
  updateRun: vi.fn(),
  putSource: vi.fn(),
  getSource: vi.fn(),
  getReference: vi.fn(),
}));

vi.mock("../_core/env", () => ({ ENV: { openaiApiKey: "unit-test-key" } }));
vi.mock("../characterLockStore", () => ({
  getCharacterLock: vi.fn(),
  insertCharacterLock: vi.fn(),
  updateCharacterLock: vi.fn(),
}));
vi.mock("../makeupMapStore", () => ({
  getLatestMakeupMapRunRecord: vi.fn(),
  getMakeupMapRunRecord: mocks.getRun,
  insertMakeupMapRunRecord: vi.fn(),
  MakeupMapStoreError: class MakeupMapStoreError extends Error { statusCode = 503; },
  updateMakeupMapRunRecord: mocks.updateRun,
}));
vi.mock("../makeupMapPrivateStorage", () => ({
  getPrivateCharacterLockImage: vi.fn(),
  getPrivateMakeupMapReference: mocks.getReference,
  getPrivateMakeupMapSourceImage: mocks.getSource,
  putPrivateMakeupMapPagePng: vi.fn(),
  putPrivateMakeupMapPdf: vi.fn(),
  putPrivateMakeupMapSourceImage: mocks.putSource,
  putPrivateCharacterLockImage: vi.fn(),
  putPrivateMakeupMapReference: vi.fn(),
}));

const { finalizeMakeupMapRun, replaceCompletedMakeupMapTask, resumeMakeupMapRun } = await import("./makeupMap");
const RUN_ID = "run_123";
const sourceUrl = (taskNumber: number) => `/api/makeup-map/runs/${RUN_ID}/source/${taskNumber}`;

function makeRun(): MakeupMapRunState {
  const plan = buildClownNo1MakeupMapPlan();
  const tasks: MakeupMapRunState["tasks"] = [{
    id: "face-lock",
    taskKind: "face-lock",
    pageNumber: 1,
    title: "Original face-lock chart",
    attempts: 1,
    status: "complete",
    imageUrl: sourceUrl(1),
    usage: [],
  }, ...plan.steps.map((step, index) => {
    const taskNumber = index + 2;
    const complete = index === 0 || index === 1;
    return {
      id: step.id,
      taskKind: "step" as const,
      stageId: step.id,
      pageNumber: taskNumber,
      title: step.title,
      instruction: step.instruction,
      attempts: complete ? 1 : 0,
      status: complete ? "complete" as const : "pending" as const,
      ...(complete ? { imageUrl: sourceUrl(taskNumber) } : {}),
      usage: [],
    };
  })];
  return {
    version: 1,
    id: RUN_ID,
    characterLockId: "lock_123",
    characterLockName: "Clown No. 1 Model",
    plan,
    status: "ready",
    productPageCount: 11,
    generatedImageCount: plan.generatedImageCount,
    tasks,
    pageAssets: [],
    pdfUrl: null,
    filename: "clown-no-1-run_123.pdf",
    referenceImagePath: null,
    approvedAt: "2026-12-12T00:00:00.000Z",
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
    errorMessage: null,
  };
}
function imageResponse(): Response {
  return new Response(JSON.stringify({
    data: [{ b64_json: Buffer.from("generated-replacement").toString("base64") }],
    usage: {
      input_tokens: 250,
      output_tokens: 6_273,
      input_tokens_details: { image_tokens: 150, text_tokens: 100 },
      output_tokens_details: { image_tokens: 6_273, text_tokens: 0 },
    },
  }), { status: 200, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.record = {
    state: makeRun(),
    activeTask: null,
    activeAt: null,
    activeToken: null,
    stopRequested: false,
  };
  mocks.getRun.mockImplementation(async () => structuredClone(mocks.record));
  mocks.updateRun.mockImplementation(async (_id: string, patch: Record<string, unknown>, filters: Record<string, unknown> = {}) => {
    if (filters.activeToken && mocks.record.activeToken !== filters.activeToken) return false;
    if (filters.leaseAvailableBefore) {
      const available = mocks.record.activeTask === null ||
        (mocks.record.activeAt && mocks.record.activeAt < filters.leaseAvailableBefore);
      if (!available) return false;
    }
    if (patch.state !== undefined) mocks.record.state = structuredClone(patch.state);
    if (patch.activeTask !== undefined) mocks.record.activeTask = patch.activeTask;
    if (patch.activeAt !== undefined) mocks.record.activeAt = patch.activeAt;
    if (patch.activeToken !== undefined) mocks.record.activeToken = patch.activeToken;
    if (patch.stopRequested !== undefined) mocks.record.stopRequested = patch.stopRequested;
    return true;
  });
  mocks.getSource.mockImplementation(async (_id: string, taskNumber: number, sourceVersion = 1) => Buffer.from(`source-${taskNumber}-v${sourceVersion}`));
  mocks.getReference.mockResolvedValue(null);
  mocks.putSource.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(imageResponse()));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("completed Makeup Map step replacement", () => {
  it("overrides an old saved Base prompt for generation without mutating the plan, then promotes a private version only after storage succeeds", async () => {
    const existingState = mocks.record.state as MakeupMapRunState;
    existingState.plan.steps[1] = {
      ...existingState.plan.steps[1]!,
      instruction: "Press on an even white base; keep eyes and lips clean.",
      layerPrompt: "Current change only: apply an even, opaque white face-paint base to facial skin. Leave eyelids, the eye area, and lips completely bare and unpainted. White is the only pigment permitted; no color makeup anywhere.",
    };
    const original = structuredClone(mocks.record.state) as MakeupMapRunState;
    const approvedPlan = JSON.stringify(original.plan);
    let pointerDuringStage: unknown;
    mocks.putSource.mockImplementation(async () => {
      const task = (mocks.record.state as MakeupMapRunState).tasks[2];
      pointerDuringStage = { status: task?.status, imageUrl: task?.imageUrl, sourceVersion: task?.sourceVersion };
    });

    const result = await replaceCompletedMakeupMapTask(RUN_ID, 3);

    expect(mocks.getSource).toHaveBeenNthCalledWith(1, RUN_ID, 1, 1);
    expect(mocks.getSource).toHaveBeenNthCalledWith(2, RUN_ID, 2, 1);
    expect(mocks.putSource).toHaveBeenCalledTimes(1);
    expect(mocks.putSource).toHaveBeenCalledWith(RUN_ID, 3, expect.any(Buffer), 2);
    expect(pointerDuringStage).toEqual({ status: "replacing", imageUrl: original.tasks[2]?.imageUrl, sourceVersion: undefined });
    expect(mocks.record.state.tasks[0]).toMatchObject({ imageUrl: original.tasks[0]?.imageUrl, status: "complete" });
    expect(mocks.record.state.tasks[1]).toMatchObject({ imageUrl: original.tasks[1]?.imageUrl, status: "complete" });
    expect(mocks.record.state.tasks[2]).toMatchObject({
      status: "complete",
      attempts: 2,
      imageUrl: sourceUrl(3),
      sourceVersion: 2,
      usage: [expect.objectContaining({ imageOutputTokens: 6_273 })],
    });
    expect(mocks.record.state.tasks[3]).toMatchObject({ status: "pending", attempts: 0 });
    expect(JSON.stringify(mocks.record.state.plan)).toBe(approvedPlan);
    expect(result.status).toBe("ready");

    const request = vi.mocked(fetch).mock.calls[0]?.[1];
    const form = request?.body as FormData;
    const prompt = String(form.get("prompt"));
    expect(prompt).toContain("CURRENT STEP ONLY — Base");
    expect(prompt).toContain("even, opaque matte-white face-paint base over the entire face");
    expect(prompt).toContain("including both eyelids and the full lip surface");
    expect(prompt).toContain("Lips must be matte white like the rest of the face");
    expect(prompt).toContain("Cover all facial skin so no skin tone shows");
    expect(prompt).toContain("only natural irises and brows retain color");
    expect(prompt).toContain("Add no other color, contour, shading, liner, or makeup");
    expect(prompt).toContain("HARD EXCLUSIONS — not applied yet");
    expect(prompt).not.toContain(original.plan.lookDescription);
    expect(form.getAll("image[]")).toHaveLength(2);
    expect((form.getAll("image[]")[0] as File).name).toBe("face-lock-anchor.png");
    expect((form.getAll("image[]")[1] as File).name).toBe("previous-makeup-state.png");
  });

  it("rejects an earlier completed page when a later page is already complete", async () => {
    const run = mocks.record.state as MakeupMapRunState;
    run.tasks[3] = { ...run.tasks[3]!, status: "complete", attempts: 1, imageUrl: sourceUrl(4) };

    await expect(replaceCompletedMakeupMapTask(RUN_ID, 3)).rejects.toThrow(/latest completed page/);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    expect(mocks.putSource).not.toHaveBeenCalled();
  });

  it("rejects a task with no retry remaining before any image request", async () => {
    const run = mocks.record.state as MakeupMapRunState;
    run.tasks[2] = { ...run.tasks[2]!, attempts: 2 };

    await expect(replaceCompletedMakeupMapTask(RUN_ID, 3)).rejects.toThrow(/one retry still available/);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    expect(mocks.putSource).not.toHaveBeenCalled();
  });

  it("keeps the old image active and logs provider usage when private staging fails", async () => {
    const old = structuredClone((mocks.record.state as MakeupMapRunState).tasks[2]);
    mocks.putSource.mockRejectedValueOnce(new Error("storage unavailable"));

    await expect(replaceCompletedMakeupMapTask(RUN_ID, 3)).rejects.toThrow(/previously saved Base image remains active/);

    expect(mocks.record.state.tasks[2]).toMatchObject({
      status: "complete",
      attempts: 2,
      imageUrl: old?.imageUrl,
      error: expect.stringContaining("storage unavailable"),
      usage: [expect.objectContaining({ imageOutputTokens: 6_273 })],
    });
    expect(mocks.record.state.tasks[2]?.sourceVersion).toBeUndefined();
    expect(mocks.record.state.tasks[0]?.imageUrl).toBe(sourceUrl(1));
    expect(mocks.record.state.tasks[1]?.imageUrl).toBe(sourceUrl(2));
  });

  it("recovers an interrupted replacement to the old completed image and requires review before later generation", async () => {
    const oldImageUrl = (mocks.record.state as MakeupMapRunState).tasks[2]?.imageUrl;
    mocks.record.state.status = "running";
    mocks.record.state.tasks[2] = { ...mocks.record.state.tasks[2]!, status: "replacing", attempts: 2 };
    mocks.record.activeTask = 3;
    mocks.record.activeAt = new Date(Date.now() - 6 * 60 * 1000);
    mocks.record.activeToken = "expired-lease";

    const result = await resumeMakeupMapRun(RUN_ID);

    expect(result.status).toBe("ready");
    expect(result.tasks[2]).toMatchObject({
      status: "complete",
      attempts: 2,
      imageUrl: oldImageUrl,
      error: expect.stringContaining("Replacement of Base was interrupted"),
    });
    expect(result.tasks[2]?.sourceVersion).toBeUndefined();
    expect(result.tasks[3]).toMatchObject({ status: "pending", attempts: 0 });
    expect(mocks.record.activeToken).toBeNull();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    expect(mocks.putSource).not.toHaveBeenCalled();
  });

  it("shares the run lease with replacement and finalization to prevent competing commits", async () => {
    let releaseFetch: (() => void) | undefined;
    const delayed = new Promise<Response>(resolve => {
      releaseFetch = () => resolve(imageResponse());
    });
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(delayed));

    const replacement = replaceCompletedMakeupMapTask(RUN_ID, 3);
    await vi.waitFor(() => expect(mocks.record.state.tasks[2]?.status).toBe("replacing"));
    await expect(replaceCompletedMakeupMapTask(RUN_ID, 3)).rejects.toThrow(/Another page request is active/);
    await expect(finalizeMakeupMapRun(RUN_ID)).rejects.toThrow(/Another page request is active/);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);

    releaseFetch?.();
    await expect(replacement).resolves.toMatchObject({ status: "ready" });
  });
});
