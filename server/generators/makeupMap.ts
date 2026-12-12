import { randomUUID } from "node:crypto";
import { nanoid } from "nanoid";
import sharp from "sharp";
import {
  MAKEUP_MAP_API_IMAGE_SIZE,
  MAKEUP_MAP_DEFAULT_STYLE_LOCK,
  MAKEUP_MAP_GENERATED_IMAGE_COUNT,
  MAKEUP_MAP_IMAGE_INPUT_PRICE_USD_PER_MILLION_TOKENS,
  MAKEUP_MAP_IMAGE_OUTPUT_PRICE_USD_PER_MILLION_TOKENS,
  MAKEUP_MAP_IMAGE_TIMEOUT_MS,
  MAKEUP_MAP_MAX_REFERENCE_BYTES,
  MAKEUP_MAP_MAX_TASK_ATTEMPTS,
  MAKEUP_MAP_MODEL_LOCK,
  MAKEUP_MAP_PAGE_SIZE_PRESET,
  MAKEUP_MAP_PDF_MAX_BYTES,
  MAKEUP_MAP_PRINT_HEIGHT,
  MAKEUP_MAP_PRINT_WIDTH,
  MAKEUP_MAP_PRODUCT_PAGE_COUNT,
  MAKEUP_MAP_STAGES,
  MAKEUP_MAP_TEXT_INPUT_PRICE_USD_PER_MILLION_TOKENS,
  buildClownNo1MakeupMapPlan,
  buildDefaultMakeupMapPlan,
  buildMakeupMapFaceLockPrompt,
  buildMakeupMapStepPrompt,
  estimateMakeupMapCost,
  validateMakeupMapPlan,
  type MakeupMapPlan,
  type MakeupMapRunState,
  type MakeupMapTaskState,
  type MakeupMapUsageRecord,
} from "@shared/makeupMap";
import { ENV } from "../_core/env";
import { assemblePdf } from "../pdfAssembly";
import { getCharacterLock, insertCharacterLock, updateCharacterLock } from "../characterLockStore";
import {
  getLatestMakeupMapRunRecord,
  getMakeupMapRunRecord,
  insertMakeupMapRunRecord,
  MakeupMapStoreError,
  updateMakeupMapRunRecord,
} from "../makeupMapStore";
import {
  getPrivateCharacterLockImage,
  getPrivateMakeupMapReference,
  getPrivateMakeupMapSourceImage,
  putPrivateMakeupMapPagePng,
  putPrivateMakeupMapPdf,
  putPrivateMakeupMapSourceImage,
  putPrivateCharacterLockImage,
  putPrivateMakeupMapReference,
} from "../makeupMapPrivateStorage";

const RUN_LEASE_TTL_MS = 5 * 60 * 1000;
const PRIMARY_IMAGE_MODEL = "gpt-image-2.6-sunburst";
const RETRY_IMAGE_MODEL = "gpt-image-2";
const PRINT_PAGE_SIZE_POINTS = { width: 612, height: 792 };
const ALLOWED_REFERENCE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

export class MakeupMapError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly run?: MakeupMapRunState
  ) {
    super(message);
    this.name = "MakeupMapError";
  }
}
export { MakeupMapStoreError };

function normalizeText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string") throw new MakeupMapError(`${label} is required.`);
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) throw new MakeupMapError(`${label} is required.`);
  if (text.length > maxLength) throw new MakeupMapError(`${label} must be ${maxLength} characters or fewer.`);
  return text;
}
function extractReferenceData(value: unknown, mimeValue: unknown): { bytes: Buffer; mimeType: string } | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new MakeupMapError("The look reference image is invalid.");
  const mimeType = typeof mimeValue === "string" ? mimeValue.toLowerCase() : "";
  if (!ALLOWED_REFERENCE_TYPES.has(mimeType)) {
    throw new MakeupMapError("Reference photos must be PNG, JPEG, or WebP images.");
  }
  const data = value.replace(/^data:[^,]+,/, "");
  if (!/^[a-zA-Z0-9+/]*={0,2}$/.test(data)) throw new MakeupMapError("The look reference image data is invalid.");
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.length > MAKEUP_MAP_MAX_REFERENCE_BYTES) {
    throw new MakeupMapError("The look reference image must be 4 MB or smaller.");
  }
  return { bytes, mimeType };
}
export function createMakeupMapPlan(input: unknown): {
  plan: MakeupMapPlan;
  estimate: ReturnType<typeof estimateMakeupMapCost>;
} {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new MakeupMapError("Look details are missing.");
  const value = input as Record<string, unknown>;
  const lookName = normalizeText(value.lookName, "Look name", 80);
  const lookDescription = typeof value.lookDescription === "string" ? value.lookDescription.replace(/\s+/g, " ").trim() : "";
  if (lookDescription.length > 1_000) throw new MakeupMapError("Look description must be 1,000 characters or fewer.");
  if (!lookDescription && value.hasReferenceImage !== true) {
    throw new MakeupMapError("Add a short look description or a reference photo.");
  }
  const characterLockId = typeof value.characterLockId === "string" && value.characterLockId.trim()
    ? normalizeText(value.characterLockId, "Character Lock ID", 80)
    : null;
  const characterLockName = typeof value.characterLockName === "string" && value.characterLockName.trim()
    ? normalizeText(value.characterLockName, "Character Lock name", 80)
    : `${lookName} Model`;
  const isClownPilot = /clown\s*no\.?\s*1/i.test(lookName);
  const plan = isClownPilot
    ? buildClownNo1MakeupMapPlan(lookName, lookDescription || undefined, characterLockId, characterLockName)
    : buildDefaultMakeupMapPlan(lookName, lookDescription, characterLockId, characterLockName);
  return { plan, estimate: estimateMakeupMapCost(plan.generatedImageCount) };
}

interface ImageUsageResponse {
  input_tokens?: number;
  output_tokens?: number;
  input_tokens_details?: { image_tokens?: number; text_tokens?: number };
  output_tokens_details?: { image_tokens?: number; text_tokens?: number };
}
interface OpenAIImageResponse {
  data?: Array<{ b64_json?: string }>;
  usage?: ImageUsageResponse;
}
interface ImageInput {
  bytes: Buffer;
  mimeType: string;
  filename: string;
}
function getUsageRecord(model: string, usage: ImageUsageResponse | undefined): MakeupMapUsageRecord {
  const imageInputTokens = usage?.input_tokens_details?.image_tokens ?? 0;
  const textInputTokens = usage?.input_tokens_details?.text_tokens ??
    Math.max(0, (usage?.input_tokens ?? 0) - imageInputTokens);
  const imageOutputTokens = usage?.output_tokens_details?.image_tokens ??
    Math.max(0, usage?.output_tokens ?? 0);
  const estimatedCostUsd =
    (imageInputTokens * MAKEUP_MAP_IMAGE_INPUT_PRICE_USD_PER_MILLION_TOKENS +
      textInputTokens * MAKEUP_MAP_TEXT_INPUT_PRICE_USD_PER_MILLION_TOKENS +
      imageOutputTokens * MAKEUP_MAP_IMAGE_OUTPUT_PRICE_USD_PER_MILLION_TOKENS) /
    1_000_000;
  return {
    model,
    imageInputTokens,
    textInputTokens,
    imageOutputTokens,
    estimatedCostUsd,
    recordedAt: new Date().toISOString(),
  };
}
function imageExtension(mimeType: string): string {
  return mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
}
function sourceImageUrl(runId: string, taskNumber: number): string {
  return `/api/makeup-map/runs/${encodeURIComponent(runId)}/source/${taskNumber}`;
}
function pageImageUrl(runId: string, pageNumber: number): string {
  return `/api/makeup-map/runs/${encodeURIComponent(runId)}/pages/${pageNumber}`;
}
function pdfDownloadUrl(runId: string): string {
  return `/api/makeup-map/runs/${encodeURIComponent(runId)}/pdf`;
}
async function callImageApi(
  prompt: string,
  images: ImageInput[],
  attemptNumber: number
): Promise<{ image: Buffer; usage: MakeupMapUsageRecord }> {
  if (!ENV.openaiApiKey) throw new MakeupMapError("The Studio's OpenAI image API key is not configured.", 503);
  if (attemptNumber < 1 || attemptNumber > MAKEUP_MAP_MAX_TASK_ATTEMPTS) {
    throw new MakeupMapError("A Makeup Map task may have one retry only.");
  }
  const model = attemptNumber === 1 ? PRIMARY_IMAGE_MODEL : RETRY_IMAGE_MODEL;
  const timeout = AbortSignal.timeout(MAKEUP_MAP_IMAGE_TIMEOUT_MS);
  let response: Response;
  if (images.length) {
    const form = new FormData();
    form.set("model", model);
    form.set("prompt", prompt);
    form.set("n", "1");
    form.set("size", MAKEUP_MAP_API_IMAGE_SIZE);
    form.set("quality", "high");
    images.forEach((image, index) => {
      form.append(
        "image[]",
        new Blob([new Uint8Array(image.bytes)], { type: image.mimeType }),
        image.filename || `reference-${index + 1}.${imageExtension(image.mimeType)}`
      );
    });
    response = await fetch("https://api.openai.com/v1/images/edits", {
      method: "POST",
      headers: { Authorization: `Bearer ${ENV.openaiApiKey}` },
      body: form,
      signal: timeout,
    });
  } else {
    response = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ENV.openaiApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ model, prompt, n: 1, size: MAKEUP_MAP_API_IMAGE_SIZE, quality: "high" }),
      signal: timeout,
    });
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 900);
    throw new Error(`${model} image request failed (${response.status})${detail ? `: ${detail}` : "."}`);
  }
  const result = (await response.json()) as OpenAIImageResponse;
  const encoded = result.data?.[0]?.b64_json;
  if (!encoded) throw new Error(`${model} returned no image data.`);
  return { image: Buffer.from(encoded, "base64"), usage: getUsageRecord(model, result.usage) };
}
async function loadRun(id: string) {
  const record = await getMakeupMapRunRecord(id);
  if (!record) throw new MakeupMapError("Makeup Map run not found.", 404);
  return record;
}
function makeTaskList(plan: MakeupMapPlan): MakeupMapTaskState[] {
  const tasks: MakeupMapTaskState[] = [{
    id: "face-lock",
    taskKind: "face-lock",
    pageNumber: 1,
    title: "Original face-lock chart",
    attempts: 0,
    status: "pending",
    usage: [],
  }];
  for (let index = 0; index < plan.steps.length; index++) {
    const step = plan.steps[index];
    tasks.push({
      id: step.id,
      taskKind: "step",
      stageId: step.id,
      pageNumber: index + 2,
      title: step.title,
      instruction: step.instruction,
      attempts: 0,
      status: "pending",
      usage: [],
    });
  }
  return tasks;
}
export async function createMakeupMapRun(input: unknown): Promise<MakeupMapRunState> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new MakeupMapError("The approved plan is missing.");
  const value = input as Record<string, unknown>;
  if (value.approved !== true) throw new MakeupMapError("Explicit plan approval is required before creating a run.");
  let plan: MakeupMapPlan;
  try {
    plan = validateMakeupMapPlan(value.plan);
  } catch (error) {
    throw new MakeupMapError(error instanceof Error ? error.message : "The Makeup Map plan is invalid.");
  }
  const reference = extractReferenceData(value.referenceImageData, value.referenceMimeType);
  if (!plan.lookDescription && !reference) throw new MakeupMapError("The approved plan needs a text look description or a reference photo.");
  const id = nanoid(18);
  const characterLockId = plan.characterLockId ?? nanoid(18);
  let savedCharacterLock = plan.characterLockId ? await getCharacterLock(plan.characterLockId) : undefined;
  if (plan.characterLockId && (!savedCharacterLock || savedCharacterLock.status !== "ready" || !savedCharacterLock.imagePath)) {
    throw new MakeupMapError("The selected Character Lock is not ready to use.", 409);
  }
  if (savedCharacterLock && savedCharacterLock.name !== plan.characterLockName) {
    throw new MakeupMapError("The selected Character Lock changed after this plan was built. Rebuild the plan and review it again.", 409);
  }
  let referenceImagePath: string | null = null;
  if (reference) {
    try {
      const metadata = await sharp(reference.bytes).metadata();
      if (!metadata.width || !metadata.height) throw new Error("The image could not be decoded.");
      referenceImagePath = await putPrivateMakeupMapReference(id, reference.bytes, reference.mimeType);
    } catch (error) {
      throw new MakeupMapError(error instanceof Error ? `The private look reference could not be saved: ${error.message}` : "The private look reference could not be saved.", 503);
    }
  }
  const now = new Date().toISOString();
  const slug = plan.lookName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "makeup-map";
  const tasks = makeTaskList(plan);
  if (savedCharacterLock?.imagePath) {
    try {
      const anchor = await getPrivateCharacterLockImage(savedCharacterLock.imagePath);
      await putPrivateMakeupMapSourceImage(id, 1, anchor);
      tasks[0] = { ...tasks[0], status: "complete", imageUrl: sourceImageUrl(id, 1), isReusedCharacterLock: true };
      savedCharacterLock = { ...savedCharacterLock, updatedAt: now };
      await updateCharacterLock(savedCharacterLock);
    } catch (error) {
      throw new MakeupMapError(error instanceof Error ? `The selected Character Lock could not be loaded: ${error.message}` : "The selected Character Lock could not be loaded.", 503);
    }
  } else {
    await insertCharacterLock({
      id: characterLockId,
      name: plan.characterLockName,
      description: plan.lookDescription,
      modelPrompt: plan.faceLock,
      imagePath: null,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });
  }
  const state: MakeupMapRunState = {
    version: 1,
    id,
    characterLockId,
    characterLockName: plan.characterLockName,
    plan,
    status: "ready",
    productPageCount: MAKEUP_MAP_PRODUCT_PAGE_COUNT,
    generatedImageCount: plan.generatedImageCount,
    tasks,
    pageAssets: [],
    pdfUrl: null,
    filename: `${slug}-${id}.pdf`,
    referenceImagePath,
    approvedAt: now,
    createdAt: now,
    updatedAt: now,
    errorMessage: null,
  };
  await insertMakeupMapRunRecord(id, state);
  return state;
}
export async function getMakeupMapRun(id: string): Promise<MakeupMapRunState> {
  return (await loadRun(id)).state;
}
export async function getLatestMakeupMapRun(): Promise<MakeupMapRunState | null> {
  const record = await getLatestMakeupMapRunRecord();
  return record?.state ?? null;
}
export async function stopMakeupMapRun(id: string): Promise<MakeupMapRunState> {
  const record = await loadRun(id);
  if (record.state.status === "complete" || record.state.status === "failed") return record.state;
  const state = { ...record.state, status: "stopped" as const, updatedAt: new Date().toISOString() };
  await updateMakeupMapRunRecord(id, { state, stopRequested: true });
  return state;
}
export async function resumeMakeupMapRun(id: string): Promise<MakeupMapRunState> {
  const record = await loadRun(id);
  if (record.state.status === "complete") return record.state;
  if (record.state.status === "failed") throw new MakeupMapError(record.state.errorMessage || "This run stopped after the permitted retry.", 409, record.state);
  const fresh = record.activeTask !== null && record.activeAt !== null && Date.now() - record.activeAt.getTime() < RUN_LEASE_TTL_MS;
  if (fresh) throw new MakeupMapError("A page is still finishing. Wait before resuming.", 409, record.state);
  let state = record.state;
  const recoveryFilter = { leaseAvailableBefore: new Date(Date.now() - RUN_LEASE_TTL_MS) };
  const interruptedReplacement = state.tasks.find(task => task.status === "replacing");
  if (interruptedReplacement) {
    const message = `Replacement of ${interruptedReplacement.title} was interrupted; its previous saved image remains active.`;
    state = {
      ...state,
      status: "ready",
      errorMessage: null,
      tasks: state.tasks.map(task => task.id === interruptedReplacement.id
        ? { ...task, status: "complete", error: message }
        : task),
      updatedAt: new Date().toISOString(),
    };
    const recovered = await updateMakeupMapRunRecord(id, {
      state,
      stopRequested: false,
      activeTask: null,
      activeAt: null,
      activeToken: null,
    }, recoveryFilter);
    if (!recovered) throw new MakeupMapError("A page action started before recovery completed. Wait before resuming.", 409, (await loadRun(id)).state);
    return state;
  }
  const interrupted = state.tasks.find(task => task.status === "generating");
  if (interrupted) {
    const exhausted = interrupted.attempts >= MAKEUP_MAP_MAX_TASK_ATTEMPTS;
    const message = exhausted
      ? `Generation ${interrupted.pageNumber} was interrupted on its final permitted attempt. No further image requests will be made.`
      : `Generation ${interrupted.pageNumber} was interrupted; one retry remains.`;
    state = {
      ...state,
      status: exhausted ? "failed" : "ready",
      errorMessage: exhausted ? message : null,
      tasks: state.tasks.map(task => task.id === interrupted.id
        ? { ...task, status: exhausted ? "failed" : "pending", error: message }
        : task),
      updatedAt: new Date().toISOString(),
    };
    const recovered = await updateMakeupMapRunRecord(id, {
      state,
      stopRequested: false,
      activeTask: null,
      activeAt: null,
      activeToken: null,
    }, recoveryFilter);
    if (!recovered) throw new MakeupMapError("A page action started before recovery completed. Wait before resuming.", 409, (await loadRun(id)).state);
  } else {
    state = { ...state, status: "ready", errorMessage: null, updatedAt: new Date().toISOString() };
    const recovered = await updateMakeupMapRunRecord(id, { state, stopRequested: false }, recoveryFilter);
    if (!recovered) throw new MakeupMapError("A page action started before recovery completed. Wait before resuming.", 409, (await loadRun(id)).state);
  }
  return state;
}
async function acquireLease(id: string, taskNumber: number): Promise<string> {
  const token = randomUUID();
  await updateMakeupMapRunRecord(
    id,
    { activeTask: taskNumber, activeAt: new Date(), activeToken: token },
    { leaseAvailableBefore: new Date(Date.now() - RUN_LEASE_TTL_MS) }
  );
  const current = await loadRun(id);
  if (current.activeToken !== token) throw new MakeupMapError("Another page request is active. Wait before continuing.", 409, current.state);
  return token;
}
async function releaseLease(id: string, token: string): Promise<void> {
  await updateMakeupMapRunRecord(id, { activeTask: null, activeAt: null, activeToken: null }, { activeToken: token });
}
function startLeaseHeartbeat(id: string, token: string): { assertActive: () => void; stop: () => void } {
  let failure: string | null = null;
  const timer = setInterval(async () => {
    if (failure) return;
    try {
      const renewed = await updateMakeupMapRunRecord(id, { activeAt: new Date() }, { activeToken: token });
      if (!renewed) failure = "The Makeup Map action lost its run lease.";
    } catch {
      failure = "The Makeup Map action could not renew its run lease.";
    }
  }, Math.max(1_000, Math.floor(RUN_LEASE_TTL_MS / 3)));
  timer.unref?.();
  return {
    assertActive: () => {
      if (failure) throw new MakeupMapError(failure, 409);
    },
    stop: () => clearInterval(timer),
  };
}
function assertTaskNumber(state: MakeupMapRunState, taskNumber: number): MakeupMapTaskState {
  if (!Number.isInteger(taskNumber) || taskNumber < 1 || taskNumber > state.tasks.length) throw new MakeupMapError("Generation number is outside the approved plan.");
  return state.tasks[taskNumber - 1];
}
async function readPrivateReference(state: MakeupMapRunState): Promise<ImageInput | null> {
  if (!state.referenceImagePath) return null;
  const stored = await getPrivateMakeupMapReference(state.referenceImagePath);
  return { bytes: stored.bytes, mimeType: stored.mimeType, filename: `look-reference.${imageExtension(stored.mimeType)}` };
}
export async function generateMakeupMapTaskAttempt(id: string, taskNumber: number): Promise<MakeupMapRunState> {
  const token = await acquireLease(id, taskNumber);
  try {
    let record = await loadRun(id);
    let state = record.state;
    const task = assertTaskNumber(state, taskNumber);
    if (record.stopRequested || state.status === "stopped") throw new MakeupMapError("The run is stopped. Resume it before generating another page.", 409, state);
    if (state.status === "failed" || task.status === "failed" || task.attempts >= MAKEUP_MAP_MAX_TASK_ATTEMPTS) {
      throw new MakeupMapError(state.errorMessage || `Generation ${taskNumber} has used its one retry. No later pages will be generated.`, 409, state);
    }
    if (task.status === "replacing") throw new MakeupMapError("This page replacement is still in progress.", 409, state);
    if (task.status === "complete") return state;
    const next = state.tasks.find(candidate => candidate.status !== "complete");
    if (next && next.id !== task.id) throw new MakeupMapError(`Generation ${next.pageNumber} is next in the saved checklist.`, 409, state);
    const attemptNumber = task.attempts + 1;
    state = {
      ...state,
      status: "running",
      errorMessage: null,
      tasks: state.tasks.map(candidate => candidate.id === task.id
        ? { ...candidate, attempts: attemptNumber, status: "generating", error: undefined }
        : candidate),
      updatedAt: new Date().toISOString(),
    };
    await updateMakeupMapRunRecord(id, { state }, { stopRequested: false });
    record = await loadRun(id);
    if (record.stopRequested) throw new MakeupMapError("The run was stopped before this generation started.", 409, record.state);
    try {
      const styleReference = await readPrivateReference(state);
      let prompt: string;
      let refs: ImageInput[] = [];
      if (task.taskKind === "face-lock") {
        prompt = buildMakeupMapFaceLockPrompt(state.plan);
      } else {
        const stepIndex = state.plan.steps.findIndex(step => step.id === task.stageId);
        if (stepIndex < 0) throw new MakeupMapError("The saved task no longer matches its approved plan.", 409, state);
        const faceLockTask = state.tasks[0];
        const previousTask = state.tasks[taskNumber - 2];
        if (!faceLockTask.imageUrl || !previousTask?.imageUrl) throw new MakeupMapError("The face-lock or previous makeup image is missing.", 409, state);
        const faceLockBytes = await getPrivateMakeupMapSourceImage(state.id, 1, faceLockTask.sourceVersion ?? 1);
        const previousBytes = stepIndex === 0
          ? null
          : await getPrivateMakeupMapSourceImage(state.id, taskNumber - 1, previousTask.sourceVersion ?? 1);
        refs = [{ bytes: faceLockBytes, mimeType: "image/png", filename: "face-lock-anchor.png" }];
        if (previousBytes) refs.push({ bytes: previousBytes, mimeType: "image/png", filename: "previous-makeup-state.png" });
        if (styleReference) refs.push(styleReference);
        prompt = buildMakeupMapStepPrompt(state.plan, stepIndex, Boolean(styleReference));
      }
      if (task.taskKind === "face-lock" && styleReference) {
        // Never feed the source person's face into identity creation; the photo
        // is stored privately and attached only as the last reference in edits.
      }
      const generated = await callImageApi(prompt, refs, attemptNumber);
      const usageAdded = {
        ...state,
        tasks: state.tasks.map(candidate => candidate.id === task.id
          ? { ...candidate, usage: [...candidate.usage, generated.usage] }
          : candidate),
        updatedAt: new Date().toISOString(),
      };
      await updateMakeupMapRunRecord(id, { state: usageAdded });
      if (task.taskKind === "face-lock") {
        const lock = await getCharacterLock(state.characterLockId);
        if (!lock) throw new MakeupMapError("The Character Lock record is missing.", 503, state);
        const imagePath = await putPrivateCharacterLockImage(state.characterLockId, generated.image);
        await updateCharacterLock({
          ...lock,
          imagePath,
          status: "ready",
          updatedAt: new Date().toISOString(),
        });
      }
      await putPrivateMakeupMapSourceImage(id, taskNumber, generated.image);
      record = await loadRun(id);
      const current = record.state;
      const completed: MakeupMapRunState = {
        ...current,
        status: record.stopRequested ? "stopped" : "ready",
        errorMessage: null,
        tasks: current.tasks.map(candidate => candidate.id === task.id
          ? { ...candidate, status: "complete", imageUrl: sourceImageUrl(id, taskNumber), error: undefined }
          : candidate),
        updatedAt: new Date().toISOString(),
      };
      await updateMakeupMapRunRecord(id, { state: completed });
      return completed;
    } catch (error) {
      const latest = await loadRun(id);
      const message = error instanceof Error ? error.message : "Image generation failed.";
      const currentTask = latest.state.tasks.find(candidate => candidate.id === task.id) ?? task;
      const retryAvailable = currentTask.attempts < MAKEUP_MAP_MAX_TASK_ATTEMPTS;
      const failed: MakeupMapRunState = {
        ...latest.state,
        status: retryAvailable ? (latest.stopRequested ? "stopped" : "ready") : "failed",
        errorMessage: retryAvailable ? null : `Generation ${taskNumber} failed after its one retry. No later pages were generated.`,
        tasks: latest.state.tasks.map(candidate => candidate.id === task.id
          ? { ...candidate, status: retryAvailable ? "pending" : "failed", error: message }
          : candidate),
        updatedAt: new Date().toISOString(),
      };
      await updateMakeupMapRunRecord(id, { state: failed });
      throw new MakeupMapError(
        retryAvailable ? `Generation ${taskNumber} failed. Review the error, then retry this page once: ${message}` : failed.errorMessage || message,
        502,
        failed
      );
    }
  } finally {
    await releaseLease(id, token).catch(() => undefined);
  }
}

export async function replaceCompletedMakeupMapTask(id: string, taskNumber: number): Promise<MakeupMapRunState> {
  const token = await acquireLease(id, taskNumber);
  const heartbeat = startLeaseHeartbeat(id, token);
  let attemptNumber = 0;
  let generatedUsage: MakeupMapUsageRecord | undefined;
  try {
    let record = await loadRun(id);
    const state = record.state;
    const task = assertTaskNumber(state, taskNumber);
    if (record.activeToken !== token) throw new MakeupMapError("Another page request is active. Wait before continuing.", 409, state);
    if (record.stopRequested || state.status !== "ready") {
      throw new MakeupMapError("Only a ready, paused Makeup Map run can replace an image.", 409, state);
    }
    if (task.taskKind !== "step" || task.status !== "complete" || !task.imageUrl || task.attempts !== 1) {
      throw new MakeupMapError("Only a completed step with its one retry still available can be replaced.", 409, state);
    }
    if (state.tasks.slice(0, taskNumber - 1).some(candidate => candidate.status !== "complete")) {
      throw new MakeupMapError("Complete earlier pages before replacing this page.", 409, state);
    }
    if (state.tasks.slice(taskNumber).some(candidate => candidate.status !== "pending" || candidate.attempts !== 0)) {
      throw new MakeupMapError("Replace only the latest completed page, before generating any later page.", 409, state);
    }
    const stepIndex = state.plan.steps.findIndex(step => step.id === task.stageId);
    if (stepIndex < 0) throw new MakeupMapError("The saved task no longer matches its approved plan.", 409, state);
    const faceLockTask = state.tasks[0];
    const previousTask = state.tasks[taskNumber - 2];
    if (!faceLockTask?.imageUrl || !previousTask?.imageUrl) {
      throw new MakeupMapError("The Character Lock or previous makeup image is missing.", 409, state);
    }

    attemptNumber = task.attempts + 1;
    const replacing: MakeupMapRunState = {
      ...state,
      status: "running",
      errorMessage: null,
      tasks: state.tasks.map(candidate => candidate.id === task.id
        ? { ...candidate, attempts: attemptNumber, status: "replacing", error: undefined }
        : candidate),
      updatedAt: new Date().toISOString(),
    };
    if (!await updateMakeupMapRunRecord(id, { state: replacing }, { activeToken: token, stopRequested: false })) {
      throw new MakeupMapError("The replacement could not reserve this page. Reload the saved run and try again.", 409, state);
    }

    try {
      heartbeat.assertActive();
      record = await loadRun(id);
      if (record.activeToken !== token || record.state.tasks[taskNumber - 1]?.status !== "replacing") {
        throw new MakeupMapError("The replacement lost its run lease before image generation.", 409, record.state);
      }
      const styleReference = await readPrivateReference(replacing);
      const faceLockBytes = await getPrivateMakeupMapSourceImage(id, 1, faceLockTask.sourceVersion ?? 1);
      const previousBytes = stepIndex === 0
        ? null
        : await getPrivateMakeupMapSourceImage(id, taskNumber - 1, previousTask.sourceVersion ?? 1);
      const refs: ImageInput[] = [{ bytes: faceLockBytes, mimeType: "image/png", filename: "face-lock-anchor.png" }];
      if (previousBytes) refs.push({ bytes: previousBytes, mimeType: "image/png", filename: "previous-makeup-state.png" });
      if (styleReference) refs.push(styleReference);
      const prompt = buildMakeupMapStepPrompt(replacing.plan, stepIndex, Boolean(styleReference));
      const generated = await callImageApi(prompt, refs, attemptNumber);
      generatedUsage = generated.usage;
      heartbeat.assertActive();
      record = await loadRun(id);
      if (record.activeToken !== token || record.state.tasks[taskNumber - 1]?.status !== "replacing") {
        throw new MakeupMapError("The replacement lost its run lease before private staging.", 409, record.state);
      }

      // The versioned private object is only a staged candidate. The run keeps
      // pointing at the old image until this upload and the state commit succeed.
      await putPrivateMakeupMapSourceImage(id, taskNumber, generated.image, attemptNumber);

      heartbeat.assertActive();
      record = await loadRun(id);
      if (record.activeToken !== token) {
        throw new MakeupMapError("The replacement lease expired before its image could be committed.", 409, record.state);
      }
      const latestTask = assertTaskNumber(record.state, taskNumber);
      if (latestTask.status !== "replacing" || latestTask.attempts !== attemptNumber) {
        throw new MakeupMapError("The saved page changed before its replacement could be committed.", 409, record.state);
      }
      const completed: MakeupMapRunState = {
        ...record.state,
        status: record.stopRequested ? "stopped" : "ready",
        errorMessage: null,
        tasks: record.state.tasks.map(candidate => candidate.id === task.id
          ? {
              ...candidate,
              status: "complete",
              imageUrl: sourceImageUrl(id, taskNumber),
              sourceVersion: attemptNumber,
              usage: [...candidate.usage, generated.usage],
              error: undefined,
            }
          : candidate),
        updatedAt: new Date().toISOString(),
      };
      if (!await updateMakeupMapRunRecord(id, { state: completed }, { activeToken: token, stopRequested: record.stopRequested })) {
        throw new MakeupMapError("The replacement was stored privately but its pointer could not be committed.", 503, record.state);
      }
      return completed;
    } catch (error) {
      const message = error instanceof Error ? error.message : "The replacement failed.";
      const latest = await loadRun(id);
      const latestTask = assertTaskNumber(latest.state, taskNumber);
      if (latestTask.status === "complete" && latestTask.sourceVersion === attemptNumber) return latest.state;
      if (latest.activeToken !== token) {
        throw new MakeupMapError(`Replacement did not commit; the previously saved ${task.title} image remains active. ${message}`, 409, latest.state);
      }
      const usageAlreadyLogged = generatedUsage && latestTask.usage.some(item => item.recordedAt === generatedUsage?.recordedAt);
      const restored: MakeupMapRunState = {
        ...latest.state,
        status: latest.stopRequested ? "stopped" : "ready",
        errorMessage: null,
        tasks: latest.state.tasks.map(candidate => candidate.id === task.id
          ? {
              ...candidate,
              status: "complete",
              usage: generatedUsage && !usageAlreadyLogged ? [...candidate.usage, generatedUsage] : candidate.usage,
              error: `Replacement failed; the previously saved image remains active. ${message}`,
            }
          : candidate),
        updatedAt: new Date().toISOString(),
      };
      if (!await updateMakeupMapRunRecord(id, { state: restored }, { activeToken: token, stopRequested: latest.stopRequested })) {
        throw new MakeupMapError(`Replacement did not commit; the previously saved ${task.title} image remains active. ${message}`, 503, latest.state);
      }
      throw new MakeupMapError(`Replacement failed; the previously saved ${task.title} image remains active. ${message}`, 502, restored);
    }
  } finally {
    heartbeat.stop();
    await releaseLease(id, token).catch(() => undefined);
  }
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function imageSvg(buffer: Buffer, title: string, subtitle: string, pageKind: "cover" | "step" | "practice"): Buffer {
  const titleSize = pageKind === "cover" ? 108 : 76;
  const subSize = pageKind === "step" ? 48 : 42;
  const heading = pageKind === "cover" ? "MAKEUP MAP" : escapeXml(title);
  const topLine = pageKind === "cover" ? escapeXml(title) : heading;
  const footerY = pageKind === "cover" ? 3190 : 3110;
  const bannerFill = pageKind === "cover" ? "#17141b" : "#ffffff";
  const bannerText = pageKind === "cover" ? "#ffffff" : "#17141b";
  const svg = `<svg width="${MAKEUP_MAP_PRINT_WIDTH}" height="${MAKEUP_MAP_PRINT_HEIGHT}" viewBox="0 0 ${MAKEUP_MAP_PRINT_WIDTH} ${MAKEUP_MAP_PRINT_HEIGHT}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#ffffff"/><rect x="90" y="70" width="2370" height="260" rx="30" fill="${bannerFill}"/><text x="1275" y="${pageKind === "cover" ? 175 : 173}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="${pageKind === "cover" ? 46 : 38}" font-weight="700" letter-spacing="6" fill="${bannerText}">${pageKind === "cover" ? "BORO MANOR · MAKEUP MAP" : "BORO MANOR · MAKEUP MAP"}</text><text x="1275" y="${pageKind === "cover" ? 288 : 281}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="${titleSize}" font-weight="700" fill="#17141b">${topLine}</text><image x="135" y="390" width="2280" height="2480" preserveAspectRatio="xMidYMid meet" href="data:image/png;base64,${buffer.toString("base64")}"/><rect x="90" y="${footerY}" width="2370" height="${pageKind === "step" ? 410 : 300}" rx="24" fill="#17141b"/><text x="1275" y="${footerY + (pageKind === "step" ? 145 : 120)}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="${subSize}" font-weight="700" fill="#ffffff">${escapeXml(subtitle)}</text>${pageKind === "cover" ? `<text x="1275" y="${footerY + 205}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="38" fill="#e7dce9">8-step tutorial · same original model throughout</text>` : ""}</svg>`;
  return Buffer.from(svg);
}
async function pageWithArt(art: Buffer, title: string, subtitle: string, kind: "cover" | "step" | "practice"): Promise<Buffer> {
  const normalizedArt = await sharp(art).flatten({ background: "#ffffff" }).png().toBuffer();
  return sharp(imageSvg(normalizedArt, title, subtitle, kind)).png().toBuffer();
}
function toolsSvg(lookName: string): Buffer {
  const rows = [
    ["SKIN PREP", "Gentle cleanser · moisturizer"],
    ["BASE", "White face paint · makeup sponge"],
    ["SHADING", "Cool charcoal makeup · blending brush"],
    ["EYES", "Matte black liner · small detail brush"],
    ["BROWS", "Black brow product or liner"],
    ["DETAIL PAINT", "Black face paint · fine brush"],
    ["LIPS + SET", "Black lip color · setting spray"],
    ["STYLING", "Black chain choker (accessory only)"],
  ];
  const rowSvg = rows.map((row, index) => {
    const col = index % 2;
    const line = Math.floor(index / 2);
    const x = col === 0 ? 140 : 1310;
    const y = 650 + line * 555;
    return `<rect x="${x}" y="${y}" width="1080" height="450" rx="28" fill="#ffffff" stroke="#d8d0dc" stroke-width="4"/><circle cx="${x + 75}" cy="${y + 85}" r="28" fill="#6a2547"/><text x="${x + 140}" y="${y + 100}" font-family="Arial, Helvetica, sans-serif" font-size="40" font-weight="700" letter-spacing="2" fill="#6a2547">${escapeXml(row[0])}</text><text x="${x + 65}" y="${y + 230}" font-family="Arial, Helvetica, sans-serif" font-size="40" fill="#242027">${escapeXml(row[1])}</text>`;
  }).join("");
  const svg = `<svg width="${MAKEUP_MAP_PRINT_WIDTH}" height="${MAKEUP_MAP_PRINT_HEIGHT}" viewBox="0 0 ${MAKEUP_MAP_PRINT_WIDTH} ${MAKEUP_MAP_PRINT_HEIGHT}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#f8f5f8"/><text x="1275" y="180" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="44" font-weight="700" letter-spacing="5" fill="#6a2547">BORO MANOR · ${escapeXml(lookName.toUpperCase())}</text><text x="1275" y="330" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="78" font-weight="700" fill="#17141b">TOOLS &amp; PRODUCT TYPES</text>${rowSvg}<text x="1275" y="3020" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="42" fill="#4c4650">Generic product types only · No brands or logos</text></svg>`;
  return Buffer.from(svg);
}
function blankPracticeChartSvg(): Buffer {
  const svg = `<svg width="${MAKEUP_MAP_PRINT_WIDTH}" height="${MAKEUP_MAP_PRINT_HEIGHT}" viewBox="0 0 ${MAKEUP_MAP_PRINT_WIDTH} ${MAKEUP_MAP_PRINT_HEIGHT}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#ffffff"/><g fill="none" stroke="#8f8994" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"><path d="M1275 520 C850 520 650 840 680 1320 C710 1830 920 2140 1275 2250 C1630 2140 1840 1830 1870 1320 C1900 840 1700 520 1275 520Z"/><path d="M680 1130 C540 1080 535 1430 710 1510 M1870 1130 C2010 1080 2015 1430 1840 1510"/><path d="M790 1120 C930 1030 1080 1030 1190 1110 M1360 1110 C1470 1030 1620 1030 1760 1120"/><path d="M820 1250 C930 1160 1060 1160 1170 1250 C1060 1340 930 1340 820 1250Z M1380 1250 C1490 1160 1620 1160 1730 1250 C1620 1340 1490 1340 1380 1250Z"/><path d="M995 1250 L995 1250 M1555 1250 L1555 1250" stroke-width="18"/><path d="M1275 1280 C1240 1450 1190 1570 1190 1630 C1225 1685 1325 1685 1360 1630"/><path d="M1020 1840 C1130 1775 1420 1775 1530 1840 C1425 1970 1125 1970 1020 1840Z M1020 1840 C1140 1870 1410 1870 1530 1840"/><path d="M995 2220 C1010 2400 950 2485 800 2540 M1555 2220 C1540 2400 1600 2485 1750 2540 M800 2540 C990 2440 1560 2440 1750 2540"/></g><g fill="none" stroke="#d8d3db" stroke-width="4" stroke-dasharray="16 18"><path d="M1275 560 L1275 2200"/><path d="M710 1250 L1840 1250"/><path d="M820 1840 L1730 1840"/></g></svg>`;
  return Buffer.from(svg);
}
async function buildProductPages(state: MakeupMapRunState): Promise<Array<{ title: string; bytes: Buffer }>> {
  const finalTask = state.tasks[state.tasks.length - 1];
  if (!state.tasks[0]?.imageUrl || !finalTask?.imageUrl) throw new Error("The face-lock or finished-look image is missing.");
  const finished = await getPrivateMakeupMapSourceImage(state.id, state.tasks.length, finalTask.sourceVersion ?? 1);
  const pages: Array<{ title: string; bytes: Buffer }> = [];
  pages.push({ title: "Cover", bytes: await pageWithArt(finished, state.plan.lookName, "A step-by-step face-chart tutorial", "cover") });
  pages.push({ title: "Tools & Product Types", bytes: await sharp(toolsSvg(state.plan.lookName)).png().toBuffer() });
  for (let index = 0; index < state.plan.steps.length; index++) {
    const step = state.plan.steps[index];
    const task = state.tasks[index + 1];
    if (!task?.imageUrl) throw new Error(`The generated ${step.title} face chart is missing.`);
    const art = await getPrivateMakeupMapSourceImage(state.id, index + 2, task.sourceVersion ?? 1);
    const title = `STEP ${String(index + 1).padStart(2, "0")} · ${step.title}`;
    pages.push({ title, bytes: await pageWithArt(art, title, step.instruction, "step") });
  }
  pages.push({ title: "Blank Practice Face Chart", bytes: await pageWithArt(blankPracticeChartSvg(), "Blank Practice Face Chart", "Plan your own version", "practice") });
  if (pages.length !== MAKEUP_MAP_PRODUCT_PAGE_COUNT) throw new Error("The assembled kit must contain exactly eleven pages.");
  return pages;
}
async function buildPdfUnderLimit(pages: Array<{ title: string; bytes: Buffer }>): Promise<Buffer> {
  for (const quality of [84, 78, 72, 66, 60]) {
    const pdfPages = await Promise.all(pages.map(async page => ({
      title: page.title,
      imageBuffer: await sharp(page.bytes).jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:2:0" }).toBuffer(),
    })));
    const pdf = await assemblePdf(pdfPages, "off", false, PRINT_PAGE_SIZE_POINTS);
    if (pdf.byteLength < MAKEUP_MAP_PDF_MAX_BYTES) return pdf;
  }
  throw new Error("The assembled PDF exceeds 20 MB after compression. Review page art before exporting.");
}
export async function finalizeMakeupMapRun(id: string): Promise<MakeupMapRunState> {
  const initial = await loadRun(id);
  if (initial.state.status === "complete") return initial.state;
  const token = await acquireLease(id, initial.state.tasks.length + 1);
  const heartbeat = startLeaseHeartbeat(id, token);
  try {
    let record = await loadRun(id);
    if (record.activeToken !== token) throw new MakeupMapError("Another Makeup Map action is active. Wait before assembling the kit.", 409, record.state);
    if (record.state.status === "complete") return record.state;
    if (record.state.tasks.some(task => task.status !== "complete")) {
      throw new MakeupMapError("Complete every saved generation page before assembling the kit.", 409, record.state);
    }
    heartbeat.assertActive();
    const pages = await buildProductPages(record.state);
    const assets = [];
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index];
      heartbeat.assertActive();
      const filename = `${record.state.filename.replace(/\.pdf$/i, "")}-page-${String(index + 1).padStart(2, "0")}.png`;
      await putPrivateMakeupMapPagePng(id, index + 1, page.bytes);
      assets.push({ pageNumber: index + 1, title: page.title, filename, pngUrl: pageImageUrl(id, index + 1) });
    }
    heartbeat.assertActive();
    const pdf = await buildPdfUnderLimit(pages);
    heartbeat.assertActive();
    await putPrivateMakeupMapPdf(id, pdf);
    heartbeat.assertActive();
    record = await loadRun(id);
    if (record.activeToken !== token) throw new MakeupMapError("The assembly lease expired before the kit could be committed.", 409, record.state);
    const completed: MakeupMapRunState = {
      ...record.state,
      status: "complete",
      pageAssets: assets,
      pdfUrl: pdfDownloadUrl(id),
      errorMessage: null,
      updatedAt: new Date().toISOString(),
    };
    if (!await updateMakeupMapRunRecord(id, { state: completed }, { activeToken: token, stopRequested: record.stopRequested })) {
      throw new MakeupMapError("The assembled kit could not be committed to the saved run.", 503, record.state);
    }
    return completed;
  } catch (error) {
    if (error instanceof MakeupMapError && error.statusCode === 409) throw error;
    const message = error instanceof Error ? error.message : "Makeup Map assembly failed.";
    const latest = await loadRun(id);
    if (latest.state.status === "complete") return latest.state;
    if (latest.activeToken !== token) throw new MakeupMapError(message, 409, latest.state);
    const state = { ...latest.state, status: "ready" as const, errorMessage: message, updatedAt: new Date().toISOString() };
    if (!await updateMakeupMapRunRecord(id, { state }, { activeToken: token })) {
      throw new MakeupMapError(message, 503, latest.state);
    }
    throw new MakeupMapError(message, 500, state);
  } finally {
    heartbeat.stop();
    await releaseLease(id, token).catch(() => undefined);
  }
}

export const makeupMapGenerationSettings = {
  modelLock: MAKEUP_MAP_MODEL_LOCK,
  styleLock: MAKEUP_MAP_DEFAULT_STYLE_LOCK,
  apiImageSize: MAKEUP_MAP_API_IMAGE_SIZE,
  printSize: `${MAKEUP_MAP_PRINT_WIDTH}x${MAKEUP_MAP_PRINT_HEIGHT}`,
  pageSizePreset: MAKEUP_MAP_PAGE_SIZE_PRESET,
  generatedImages: MAKEUP_MAP_GENERATED_IMAGE_COUNT,
};
