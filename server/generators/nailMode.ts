import { randomUUID } from "node:crypto";
import { nanoid } from "nanoid";
import sharp from "sharp";
import {
  NAIL_MODE_API_IMAGE_SIZE,
  NAIL_MODE_COVER_IMAGE_SIZE,
  NAIL_MODE_DESIGNS,
  NAIL_MODE_GENERATED_IMAGE_COUNT,
  NAIL_MODE_IMAGE_TIMEOUT_MS,
  NAIL_MODE_MAX_TASK_ATTEMPTS,
  NAIL_MODE_MAX_REFERENCE_BYTES,
  NAIL_MODE_MAIN_SHAPE_REVISION_INSTRUCTION,
  NAIL_MODE_PAGE_SIZE_PRESET,
  NAIL_MODE_PDF_MAX_BYTES,
  NAIL_MODE_PRINT_HEIGHT,
  NAIL_MODE_PRINT_WIDTH,
  NAIL_MODE_PRODUCT_PAGE_COUNT,
  NAIL_MODE_STAGES,
  NAIL_MODE_IMAGE_INPUT_PRICE_USD_PER_MILLION_TOKENS,
  NAIL_MODE_IMAGE_OUTPUT_PRICE_USD_PER_MILLION_TOKENS,
  NAIL_MODE_TEXT_INPUT_PRICE_USD_PER_MILLION_TOKENS,
  buildDefaultNailModePlan,
  buildNailModeColorDesignPrompt,
  buildNailModeCoverPrompt,
  buildNailModeLineArtPrompt,
  buildNailModeMainShapeRevisionPrompt,
  buildNailModeRoseRevisionDetailPrompt,
  buildNailModeStepPrompt,
  estimateNailModeCost,
  estimateNailModeMainShapeRevision,
  validateNailModePlan,
  type NailModeCostEstimate,
  type NailModePlan,
  type NailModeRunState,
  type NailModeTaskKind,
  type NailModeTaskState,
  type NailModeRunRevision,
  type NailModeSingleImageEstimate,
  type NailModeUsageRecord,
} from "@shared/nailMode";
import { ENV } from "../_core/env";
import { assemblePdf } from "../pdfAssembly";
import {
  getLatestNailModeRunRecord,
  getNailModeRunRecord,
  insertNailModeRunRecord,
  NailModeStoreError,
  updateNailModeRunRecord,
} from "../nailModeStore";
import {
  getPrivateNailModeSourceImage,
  getPrivateNailModeRevisionReference,
  putPrivateNailModePagePng,
  putPrivateNailModePdf,
  putPrivateNailModeRevisionReference,
  putPrivateNailModeSourceImage,
} from "../nailModePrivateStorage";

const RUN_LEASE_TTL_MS = 5 * 60 * 1000;
const PRIMARY_IMAGE_MODEL = "gpt-image-2.6-sunburst";
const RETRY_IMAGE_MODEL = "gpt-image-2";
const PRINT_PAGE_SIZE_POINTS = { width: 612, height: 792 };

export class NailModeError extends Error {
  constructor(message: string, readonly statusCode = 400, readonly run?: NailModeRunState) {
    super(message);
    this.name = "NailModeError";
  }
}
export { NailModeStoreError };

function normalizeText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string") throw new NailModeError(`${label} is required.`);
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) throw new NailModeError(`${label} is required.`);
  if (text.length > maxLength) throw new NailModeError(`${label} must be ${maxLength} characters or fewer.`);
  return text;
}
export function createNailModePlan(input: unknown): { plan: NailModePlan; estimate: NailModeCostEstimate } {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new NailModeError("Pilot details are missing.");
  const value = input as Record<string, unknown>;
  const productName = normalizeText(value.productName ?? "Manor Nails No. 1", "Product name", 80);
  const lookDescription = normalizeText(value.lookDescription ?? "A gothic manor nail-art set of bold, simple icons, each readable at 12 mm.", "Look description", 1_000);
  const heroDesignId = value.heroDesignId ?? "rose";
  let plan: NailModePlan;
  try {
    const defaults = buildDefaultNailModePlan(productName, lookDescription, heroDesignId as NailModePlan["heroDesignId"]);
    plan = validateNailModePlan(defaults);
  } catch (error) {
    throw new NailModeError(error instanceof Error ? error.message : "The Nail Mode plan is invalid.");
  }
  return { plan, estimate: estimateNailModeCost(plan.generatedImageCount) };
}

interface ImageUsageResponse {
  input_tokens?: number;
  output_tokens?: number;
  input_tokens_details?: { image_tokens?: number; text_tokens?: number };
  output_tokens_details?: { image_tokens?: number; text_tokens?: number };
}
interface OpenAIImageResponse { data?: Array<{ b64_json?: string }>; usage?: ImageUsageResponse; }
interface ImageInput { bytes: Buffer; mimeType: string; filename: string; }
function usageRecord(model: string, usage: ImageUsageResponse | undefined): NailModeUsageRecord {
  const imageInputTokens = usage?.input_tokens_details?.image_tokens ?? 0;
  const textInputTokens = usage?.input_tokens_details?.text_tokens ?? Math.max(0, (usage?.input_tokens ?? 0) - imageInputTokens);
  const imageOutputTokens = usage?.output_tokens_details?.image_tokens ?? Math.max(0, usage?.output_tokens ?? 0);
  const estimatedCostUsd = (imageInputTokens * NAIL_MODE_IMAGE_INPUT_PRICE_USD_PER_MILLION_TOKENS + textInputTokens * NAIL_MODE_TEXT_INPUT_PRICE_USD_PER_MILLION_TOKENS + imageOutputTokens * NAIL_MODE_IMAGE_OUTPUT_PRICE_USD_PER_MILLION_TOKENS) / 1_000_000;
  return { model, imageInputTokens, textInputTokens, imageOutputTokens, estimatedCostUsd, recordedAt: new Date().toISOString() };
}
async function callImageApi(prompt: string, images: ImageInput[], size: string, attempt: number): Promise<{ image: Buffer; usage: NailModeUsageRecord }> {
  if (!ENV.openaiApiKey) throw new NailModeError("The Studio's OpenAI image API key is not configured.", 503);
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > NAIL_MODE_MAX_TASK_ATTEMPTS) throw new NailModeError("A Nail Mode image may have one retry only.");
  const model = attempt === 1 ? PRIMARY_IMAGE_MODEL : RETRY_IMAGE_MODEL;
  const signal = AbortSignal.timeout(NAIL_MODE_IMAGE_TIMEOUT_MS);
  let response: Response;
  if (images.length) {
    const form = new FormData();
    form.set("model", model);
    form.set("prompt", prompt);
    form.set("n", "1");
    form.set("size", size);
    form.set("quality", "high");
    images.forEach((image, index) => form.append("image[]", new Blob([new Uint8Array(image.bytes)], { type: image.mimeType }), image.filename || `reference-${index + 1}.png`));
    response = await fetch("https://api.openai.com/v1/images/edits", { method: "POST", headers: { Authorization: `Bearer ${ENV.openaiApiKey}` }, body: form, signal });
  } else {
    response = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST", headers: { Authorization: `Bearer ${ENV.openaiApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt, n: 1, size, quality: "high" }), signal,
    });
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 900);
    throw new Error(`${model} image request failed (${response.status})${detail ? `: ${detail}` : "."}`);
  }
  const result = await response.json() as OpenAIImageResponse;
  const encoded = result.data?.[0]?.b64_json;
  if (!encoded) throw new Error(`${model} returned no image data.`);
  return { image: Buffer.from(encoded, "base64"), usage: usageRecord(model, result.usage) };
}
async function loadRecord(id: string) {
  const record = await getNailModeRunRecord(id);
  if (!record) throw new NailModeError("Nail Mode run not found.", 404);
  return record;
}
function safeProductSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "nail-mode";
}
function sourceUrl(runId: string, taskNumber: number, sourceVersion = 1): string {
  const path = `/api/nail-mode/runs/${encodeURIComponent(runId)}/source/${taskNumber}`;
  return sourceVersion > 1 ? `${path}?v=${sourceVersion}` : path;
}
function pageUrl(runId: string, pageNumber: number): string { return `/api/nail-mode/runs/${encodeURIComponent(runId)}/pages/${pageNumber}`; }
function pdfUrl(runId: string): string { return `/api/nail-mode/runs/${encodeURIComponent(runId)}/pdf`; }
function makeTasks(plan: NailModePlan): NailModeTaskState[] {
  const tasks: NailModeTaskState[] = [{ id: "cover", taskKind: "cover", pageNumber: 1, title: "Gothic finished-manicure cover", attempts: 0, status: "pending", reviewApproved: false, usage: [] }];
  for (const design of plan.designs) tasks.push({ id: `color-${design.id}`, taskKind: "color-design", pageNumber: 3, title: `${design.name} · full color`, designId: design.id, attempts: 0, status: "pending", reviewApproved: false, usage: [] });
  for (const design of plan.designs) tasks.push({ id: `line-${design.id}`, taskKind: "line-design", pageNumber: 4, title: `${design.name} · line art`, designId: design.id, attempts: 0, status: "pending", reviewApproved: false, usage: [] });
  for (let index = 0; index < plan.steps.length; index++) {
    const step = plan.steps[index];
    tasks.push({ id: `step-${step.id}`, taskKind: "step", pageNumber: 5 + index, title: `Step ${index + 1} · ${step.title}`, stageId: step.id, attempts: 0, status: "pending", reviewApproved: false, usage: [] });
  }
  return tasks;
}
export async function createNailModeRun(input: unknown): Promise<NailModeRunState> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new NailModeError("The approved Nail Mode plan is missing.");
  const value = input as Record<string, unknown>;
  if (value.approved !== true) throw new NailModeError("Explicit plan approval is required before creating a run.");
  let plan: NailModePlan;
  try { plan = validateNailModePlan(value.plan); }
  catch (error) { throw new NailModeError(error instanceof Error ? error.message : "The Nail Mode plan is invalid."); }
  const id = nanoid(18);
  const now = new Date().toISOString();
  const state: NailModeRunState = {
    version: 1, id, plan, status: "ready", productPageCount: NAIL_MODE_PRODUCT_PAGE_COUNT,
    generatedImageCount: plan.generatedImageCount, tasks: makeTasks(plan), pageAssets: [], pdfUrl: null,
    filename: `${safeProductSlug(plan.productName)}-${id}.pdf`, approvedAt: now, createdAt: now, updatedAt: now, errorMessage: null,
  };
  await insertNailModeRunRecord(id, state);
  return state;
}
export async function getNailModeRun(id: string): Promise<NailModeRunState> { return (await loadRecord(id)).state; }
export async function getLatestNailModeRun(): Promise<NailModeRunState | null> { return (await getLatestNailModeRunRecord())?.state ?? null; }

type MainShapeRevisionMimeType = NailModeRunRevision["referenceMimeType"];
async function validateMainShapeRevisionReference(bytes: Buffer, mimeType: MainShapeRevisionMimeType): Promise<void> {
  if (!Buffer.isBuffer(bytes) || bytes.byteLength === 0 || bytes.byteLength > NAIL_MODE_MAX_REFERENCE_BYTES) {
    throw new NailModeError(`Choose a non-empty rose reference image no larger than ${NAIL_MODE_MAX_REFERENCE_BYTES / (1024 * 1024)} MB.`);
  }
  const expectedFormat = mimeType === "image/jpeg" ? "jpeg" : mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : null;
  if (!expectedFormat) throw new NailModeError("The rose reference must be a JPEG, PNG, or WebP image.");
  let format: string | undefined;
  let width: number | undefined;
  let height: number | undefined;
  try {
    const metadata = await sharp(bytes, { failOn: "error" }).metadata();
    format = metadata.format;
    width = metadata.width;
    height = metadata.height;
  }
  catch { throw new NailModeError("The supplied rose reference is not a readable image."); }
  if (format !== expectedFormat || !width || !height) {
    throw new NailModeError("The rose reference content does not match its declared image type.");
  }
}

function assertMainShapeRevisionSource(state: NailModeRunState): void {
  if (state.plan.productName !== "Manor Nails No. 1" || state.plan.heroDesignId !== "rose" || state.tasks.length !== 26) {
    throw new NailModeError("This revision path is limited to the Manor Nails No. 1 Gothic rose run.", 409, state);
  }
  if (!state.plan.steps[1]?.layerPrompt.toLowerCase().includes("antique ivory")) {
    throw new NailModeError("The saved Base color plan does not confirm the approved antique-ivory nail.", 409, state);
  }
  const expectedIds = ["step-base-color", "step-main-shape", "step-detail", "step-top-coat"];
  for (let offset = 0; offset < expectedIds.length; offset++) {
    const task = state.tasks[22 + offset];
    if (task?.id !== expectedIds[offset]) throw new NailModeError("The saved run no longer matches the approved Main shape sequence.", 409, state);
  }
  for (let index = 0; index < 23; index++) {
    const task = state.tasks[index];
    if (!task || task.status !== "complete" || !task.reviewApproved || !task.sourceVersion) {
      throw new NailModeError("Approve and save every image through the antique-ivory Base color before creating this revision.", 409, state);
    }
  }
  if ([23, 24].some(index => state.tasks[index].status !== "complete" || !state.tasks[index].reviewApproved || !state.tasks[index].sourceVersion)) {
    throw new NailModeError("The original Main shape and Detail must remain approved in the source run before forking.", 409, state);
  }
  const topCoat = state.tasks[25];
  if (topCoat.status !== "complete" || topCoat.reviewApproved || !topCoat.sourceVersion) {
    throw new NailModeError("The revision fork is available only while the existing Top coat is saved and awaiting review.", 409, state);
  }
}

export async function forkNailModeMainShapeRevision(
  sourceRunId: string,
  referenceBytes: Buffer,
  referenceMimeType: MainShapeRevisionMimeType,
): Promise<{ run: NailModeRunState; estimate: NailModeSingleImageEstimate }> {
  await validateMainShapeRevisionReference(referenceBytes, referenceMimeType);
  const sourceRecord = await loadRecord(sourceRunId);
  if (sourceRecord.activeTask !== null || sourceRecord.activeAt !== null || sourceRecord.activeToken !== null || sourceRecord.stopRequested || sourceRecord.state.status !== "ready") {
    throw new NailModeError("The source run must be ready and inactive before it can be forked.", 409, sourceRecord.state);
  }
  const source = sourceRecord.state;
  assertMainShapeRevisionSource(source);

  const approvedSourceImages: Array<{ taskNumber: number; sourceVersion: number; bytes: Buffer }> = [];
  for (let index = 0; index < 23; index++) {
    const task = source.tasks[index];
    const sourceVersion = task.sourceVersion!;
    try {
      const bytes = await getPrivateNailModeSourceImage(sourceRunId, index + 1, sourceVersion);
      if (!Buffer.isBuffer(bytes) || bytes.byteLength === 0) throw new Error("The private object is empty.");
      approvedSourceImages.push({ taskNumber: index + 1, sourceVersion, bytes });
    } catch (error) {
      const detail = error instanceof Error ? ` ${error.message}` : "";
      throw new NailModeError(`The approved private source image for task ${index + 1} could not be verified; no revision fork was created.${detail}`, 503, source);
    }
  }

  const id = nanoid(18);
  const now = new Date().toISOString();
  const revisionPrompt = buildNailModeMainShapeRevisionPrompt(source.plan);
  const plan = validateNailModePlan({
    ...source.plan,
    steps: source.plan.steps.map((step, index) => index === 2 ? {
      ...step,
      instruction: "Place the reference-matched rose in the center of the antique-ivory nail.",
      layerPrompt: NAIL_MODE_MAIN_SHAPE_REVISION_INSTRUCTION,
    } : step),
  });

  for (const sourceImage of approvedSourceImages) {
    await putPrivateNailModeSourceImage(id, sourceImage.taskNumber, sourceImage.bytes, sourceImage.sourceVersion);
  }
  await putPrivateNailModeRevisionReference(id, referenceBytes, referenceMimeType);
  const latestSource = await loadRecord(sourceRunId);
  if (latestSource.activeTask !== null || latestSource.activeAt !== null || latestSource.activeToken !== null || latestSource.stopRequested || latestSource.state.status !== "ready" || JSON.stringify(latestSource.state) !== JSON.stringify(source)) {
    throw new NailModeError("The source run changed while the revision copy was being prepared; no new run was saved.", 409, latestSource.state);
  }

  const tasks = source.tasks.map((task, index): NailModeTaskState => index < 23 ? {
    ...task,
    imageUrl: sourceUrl(id, index + 1, task.sourceVersion!),
    error: undefined,
  } : {
    ...task,
    attempts: 0,
    status: "pending",
    reviewApproved: false,
    imageUrl: undefined,
    sourceVersion: undefined,
    error: undefined,
    usage: [],
  });
  const revision: NailModeRunRevision = { kind: "main-shape-rose-reference", sourceRunId, referenceMimeType, prompt: revisionPrompt, createdAt: now };
  const fork: NailModeRunState = {
    ...source,
    id,
    plan,
    revision,
    status: "ready",
    tasks,
    pageAssets: [],
    pdfUrl: null,
    filename: `${safeProductSlug(plan.productName)}-${id}.pdf`,
    approvedAt: now,
    createdAt: now,
    updatedAt: now,
    errorMessage: null,
  };
  await insertNailModeRunRecord(id, fork);
  return { run: fork, estimate: estimateNailModeMainShapeRevision() };
}

async function acquireLease(id: string, taskNumber: number): Promise<string> {
  const token = randomUUID();
  await updateNailModeRunRecord(id, { activeTask: taskNumber, activeAt: new Date(), activeToken: token }, { leaseAvailableBefore: new Date(Date.now() - RUN_LEASE_TTL_MS) });
  const current = await loadRecord(id);
  if (current.activeToken !== token) throw new NailModeError("Another Nail Mode action is active. Wait before continuing.", 409, current.state);
  return token;
}
async function releaseLease(id: string, token: string): Promise<void> {
  await updateNailModeRunRecord(id, { activeTask: null, activeAt: null, activeToken: null }, { activeToken: token });
}
function startHeartbeat(id: string, token: string) {
  let failure: string | null = null;
  const timer = setInterval(async () => {
    if (failure) return;
    try {
      if (!await updateNailModeRunRecord(id, { activeAt: new Date() }, { activeToken: token })) failure = "The Nail Mode action lost its run lease.";
    } catch { failure = "The Nail Mode action could not renew its run lease."; }
  }, Math.max(1_000, Math.floor(RUN_LEASE_TTL_MS / 3)));
  timer.unref?.();
  return { assertActive: () => { if (failure) throw new NailModeError(failure, 409); }, stop: () => clearInterval(timer) };
}

function taskIndexForDesign(plan: NailModePlan, designId: string, kind: "color-design" | "line-design"): number {
  const index = plan.designs.findIndex(design => design.id === designId);
  if (index < 0) throw new NailModeError("The saved image task does not match an approved nail motif.", 409);
  return kind === "color-design" ? 1 + index : 1 + NAIL_MODE_DESIGNS.length + index;
}
async function imageInputsForTask(state: NailModeRunState, taskIndex: number, simplifySpiderBody = false): Promise<{ prompt: string; images: ImageInput[]; size: string }> {
  const task = state.tasks[taskIndex];
  if (!task) throw new NailModeError("The generation task no longer matches its approved plan.", 409);
  if (task.taskKind === "cover") return { prompt: buildNailModeCoverPrompt(state.plan), images: [], size: NAIL_MODE_COVER_IMAGE_SIZE };
  if (task.taskKind === "color-design") {
    const index = state.plan.designs.findIndex(design => design.id === task.designId);
    return { prompt: buildNailModeColorDesignPrompt(state.plan, index), images: [], size: NAIL_MODE_API_IMAGE_SIZE };
  }
  if (task.taskKind === "line-design") {
    const index = state.plan.designs.findIndex(design => design.id === task.designId);
    const colorTaskIndex = taskIndexForDesign(state.plan, task.designId ?? "", "color-design");
    const colorTask = state.tasks[colorTaskIndex];
    if (!colorTask?.reviewApproved || !colorTask.sourceVersion) throw new NailModeError("Approve the matching full-color motif before making its line-art edit.", 409);
    const bytes = await getPrivateNailModeSourceImage(state.id, colorTaskIndex + 1, colorTask.sourceVersion);
    return { prompt: buildNailModeLineArtPrompt(state.plan, index, simplifySpiderBody), images: [{ bytes, mimeType: "image/png", filename: `${task.designId}-full-color-source.png` }], size: NAIL_MODE_API_IMAGE_SIZE };
  }
  const stepIndex = state.plan.steps.findIndex(step => step.id === task.stageId);
  if (stepIndex < 0) throw new NailModeError("The nail-step task no longer matches its approved plan.", 409);
  if (stepIndex === 0) return { prompt: buildNailModeStepPrompt(state.plan, stepIndex), images: [], size: NAIL_MODE_API_IMAGE_SIZE };
  const previousTaskIndex = 1 + NAIL_MODE_DESIGNS.length * 2 + (stepIndex - 1);
  const previousTask = state.tasks[previousTaskIndex];
  if (!previousTask?.reviewApproved || !previousTask.sourceVersion) throw new NailModeError("Approve the previous nail step before continuing.", 409);
  const previousBytes = await getPrivateNailModeSourceImage(state.id, previousTaskIndex + 1, previousTask.sourceVersion);
  const images: ImageInput[] = [{ bytes: previousBytes, mimeType: "image/png", filename: "previous-nail-step.png" }];
  if (stepIndex === 2) {
    if (state.revision?.kind === "main-shape-rose-reference") {
      if (task.id !== "step-main-shape" || taskIndex !== 23 || previousTask.id !== "step-base-color") {
        throw new NailModeError("The rose-reference revision can only generate Main shape task 24 from the approved Base color.", 409, state);
      }
      const roseReference = await getPrivateNailModeRevisionReference(state.id, state.revision.referenceMimeType);
      images.push({ bytes: roseReference, mimeType: state.revision.referenceMimeType, filename: "supplied-rose-visual-reference" });
      return { prompt: state.revision.prompt, images, size: NAIL_MODE_API_IMAGE_SIZE };
    }
    const heroIndex = state.plan.designs.findIndex(design => design.id === state.plan.heroDesignId);
    const heroTaskIndex = 1 + heroIndex;
    const heroTask = state.tasks[heroTaskIndex];
    if (!heroTask?.reviewApproved || !heroTask.sourceVersion) throw new NailModeError("Approve the hero motif before placing it on the nail-step page.", 409);
    const heroBytes = await getPrivateNailModeSourceImage(state.id, heroTaskIndex + 1, heroTask.sourceVersion);
    images.push({ bytes: heroBytes, mimeType: "image/png", filename: "approved-hero-motif.png" });
  }
  const isRoseRevisionDetailTask = state.revision?.kind === "main-shape-rose-reference"
    && state.plan.productName === "Manor Nails No. 1"
    && task.id === "step-detail"
    && taskIndex === 24
    && stepIndex === 3;
  const prompt = isRoseRevisionDetailTask
    ? buildNailModeRoseRevisionDetailPrompt(state.plan)
    : buildNailModeStepPrompt(state.plan, stepIndex);
  return { prompt, images, size: NAIL_MODE_API_IMAGE_SIZE };
}
function assertTaskNumber(state: NailModeRunState, taskNumber: number): NailModeTaskState {
  if (!Number.isInteger(taskNumber) || taskNumber < 1 || taskNumber > state.tasks.length) throw new NailModeError("Generation number is outside the approved Nail Mode plan.");
  return state.tasks[taskNumber - 1];
}
function assertSpiderReviewRetryAllowed(state: NailModeRunState, taskNumber: number, task: NailModeTaskState): void {
  const sourceTaskIndex = taskIndexForDesign(state.plan, "spider", "color-design");
  const sourceTask = state.tasks[sourceTaskIndex];
  if (state.plan.productName !== "Manor Nails No. 1" || taskNumber !== 18 || task.id !== "line-spider" || task.taskKind !== "line-design" || task.designId !== "spider") {
    throw new NailModeError("The simplified retry is only available for Spider line-art task 18 in Manor Nails No. 1.", 409, state);
  }
  if (state.status !== "ready" || task.status !== "complete" || task.reviewApproved || task.attempts !== 1 || task.sourceVersion !== 1) {
    throw new NailModeError("The Spider simplification retry is available only once for its unapproved first line-art result.", 409, state);
  }
  if (sourceTaskIndex !== 7 || sourceTask?.id !== "color-spider" || sourceTask.taskKind !== "color-design" || sourceTask.designId !== "spider" || sourceTask.status !== "complete" || !sourceTask.reviewApproved || !sourceTask.sourceVersion) {
    throw new NailModeError("Approve the matching full-color Spider source at task 8 before retrying its line art.", 409, state);
  }
  if (state.tasks.slice(0, taskNumber - 1).some(previous => previous.status !== "complete" || !previous.reviewApproved)) {
    throw new NailModeError("Approve every image before Spider line-art task 18 before retrying.", 409, state);
  }
}
export function generateNailModeTaskAttempt(id: string, taskNumber: number): Promise<NailModeRunState> {
  return runNailModeTaskAttempt(id, taskNumber, "next");
}
export function retrySpiderLineArtTask(id: string, taskNumber: number): Promise<NailModeRunState> {
  return runNailModeTaskAttempt(id, taskNumber, "spider-review-retry");
}
async function runNailModeTaskAttempt(id: string, taskNumber: number, mode: "next" | "spider-review-retry"): Promise<NailModeRunState> {
  const isSpiderReviewRetry = mode === "spider-review-retry";
  const token = await acquireLease(id, taskNumber);
  const heartbeat = startHeartbeat(id, token);
  try {
    let record = await loadRecord(id);
    let state = record.state;
    const task = assertTaskNumber(state, taskNumber);
    const singleAttemptRevision = state.revision?.kind === "main-shape-rose-reference" && task.id === "step-main-shape" && taskNumber === 24;
    const maxAttempts = singleAttemptRevision ? 1 : NAIL_MODE_MAX_TASK_ATTEMPTS;
    if (record.stopRequested || state.status === "stopped") throw new NailModeError("The run is stopped. Resume it before generating another image.", 409, state);
    if (state.status === "failed" || task.status === "failed" || task.attempts >= maxAttempts) throw new NailModeError(state.errorMessage || (singleAttemptRevision ? "This Main shape revision has used its one authorized image attempt." : "This image has used its one retry. No later images will be generated."), 409, state);
    if (isSpiderReviewRetry) assertSpiderReviewRetryAllowed(state, taskNumber, task);
    else if (task.status === "complete") throw new NailModeError("This image is already complete. Review and approve it before continuing.", 409, state);
    const nextIndex = state.tasks.findIndex(candidate => candidate.status !== "complete");
    const attemptTaskIndex = isSpiderReviewRetry ? taskNumber - 1 : nextIndex;
    if (!isSpiderReviewRetry && (nextIndex < 0 || nextIndex !== taskNumber - 1)) throw new NailModeError("Generate only the next image in the approved checklist.", 409, state);
    if (state.tasks.slice(0, attemptTaskIndex).some(candidate => candidate.status !== "complete" || !candidate.reviewApproved)) throw new NailModeError("Approve the previous generated image before generating the next one.", 409, state);
    const attempt = task.attempts + 1;
    const starting: NailModeRunState = {
      ...state, status: "running", errorMessage: null,
      tasks: state.tasks.map(candidate => candidate.id === task.id ? { ...candidate, attempts: attempt, status: "generating", error: undefined } : candidate),
      updatedAt: new Date().toISOString(),
    };
    if (!await updateNailModeRunRecord(id, { state: starting }, { activeToken: token, stopRequested: false })) throw new NailModeError("The run stopped before this image generation started.", 409, state);
    record = await loadRecord(id);
    if (record.stopRequested || record.activeToken !== token) throw new NailModeError("The run was stopped before this image generation started.", 409, record.state);
    let generatedUsage: NailModeUsageRecord | undefined;
    try {
      heartbeat.assertActive();
      const { prompt, images, size } = await imageInputsForTask(starting, attemptTaskIndex, isSpiderReviewRetry);
      const generated = await callImageApi(prompt, images, size, attempt);
      generatedUsage = generated.usage;
      heartbeat.assertActive();
      await putPrivateNailModeSourceImage(id, taskNumber, generated.image, attempt);
      record = await loadRecord(id);
      if (record.activeToken !== token) throw new NailModeError("The page action lost its run lease before its private image was saved.", 409, record.state);
      const latest = record.state;
      const completed: NailModeRunState = {
        ...latest,
        status: record.stopRequested ? "stopped" : "ready",
        errorMessage: null,
        tasks: latest.tasks.map(candidate => candidate.id === task.id ? {
          ...candidate, status: "complete", reviewApproved: false, sourceVersion: attempt,
          imageUrl: sourceUrl(id, taskNumber, attempt), usage: [...candidate.usage, generated.usage], error: undefined,
        } : candidate),
        updatedAt: new Date().toISOString(),
      };
      if (!await updateNailModeRunRecord(id, { state: completed }, { activeToken: token })) throw new NailModeError("The saved image could not be committed to the run.", 503, latest);
      return completed;
    } catch (error) {
      const latestRecord = await loadRecord(id);
      const latest = latestRecord.state;
      const currentTask = latest.tasks[taskNumber - 1] ?? task;
      const canRetry = !singleAttemptRevision && currentTask.attempts < NAIL_MODE_MAX_TASK_ATTEMPTS;
      const message = error instanceof Error ? error.message : "Image generation failed.";
      const failureLimit = singleAttemptRevision ? "after its only authorized image attempt" : "after its one retry";
      const failed: NailModeRunState = {
        ...latest,
        status: latestRecord.stopRequested ? "stopped" : isSpiderReviewRetry ? "ready" : canRetry ? "ready" : "failed",
        errorMessage: isSpiderReviewRetry || canRetry ? null : `Generation ${taskNumber} failed ${failureLimit}. No later images were generated.`,
        tasks: latest.tasks.map(candidate => candidate.id === task.id ? {
          ...candidate,
          status: isSpiderReviewRetry ? "complete" : canRetry ? "pending" : "failed",
          error: isSpiderReviewRetry ? `Spider simplification retry failed: ${message}` : message,
          ...(generatedUsage ? { usage: [...candidate.usage, generatedUsage] } : {}),
        } : candidate),
        updatedAt: new Date().toISOString(),
      };
      await updateNailModeRunRecord(id, { state: failed }, { activeToken: token });
      const failureMessage = isSpiderReviewRetry
        ? `The Spider simplification retry failed; the previous image remains saved for review: ${message}`
        : canRetry ? `Image ${taskNumber} failed. Review the error, then retry this image once: ${message}` : failed.errorMessage || message;
      throw new NailModeError(failureMessage, 502, failed);
    }
  } finally {
    heartbeat.stop();
    await releaseLease(id, token).catch(() => undefined);
  }
}
export async function approveNailModeTask(id: string, taskNumber: number): Promise<NailModeRunState> {
  const record = await loadRecord(id);
  const state = record.state;
  if (record.activeTask !== null || record.activeToken !== null) throw new NailModeError("Wait for the current image to finish before reviewing it.", 409, state);
  if (record.stopRequested || state.status === "stopped") throw new NailModeError("Resume the stopped run before approving a page.", 409, state);
  const task = assertTaskNumber(state, taskNumber);
  if (task.status !== "complete") throw new NailModeError("Only a completed image can be approved.", 409, state);
  if (task.reviewApproved) return state;
  if (state.tasks.slice(0, taskNumber - 1).some(previous => previous.status !== "complete" || !previous.reviewApproved)) throw new NailModeError("Review the images in checklist order.", 409, state);
  const approved: NailModeRunState = {
    ...state,
    status: "ready",
    errorMessage: null,
    tasks: state.tasks.map(candidate => candidate.id === task.id ? { ...candidate, reviewApproved: true } : candidate),
    updatedAt: new Date().toISOString(),
  };
  if (!await updateNailModeRunRecord(id, { state: approved }, { stopRequested: false, leaseAvailableBefore: new Date(Date.now() - RUN_LEASE_TTL_MS) })) throw new NailModeError("The run changed while this image was being approved. Reload its saved state.", 409, (await loadRecord(id)).state);
  return approved;
}
export async function stopNailModeRun(id: string): Promise<NailModeRunState> {
  const record = await loadRecord(id);
  if (["complete", "failed"].includes(record.state.status)) return record.state;
  const state = { ...record.state, status: "stopped" as const, updatedAt: new Date().toISOString() };
  await updateNailModeRunRecord(id, { state, stopRequested: true });
  return state;
}
export async function resumeNailModeRun(id: string): Promise<NailModeRunState> {
  const record = await loadRecord(id);
  if (record.state.status === "complete") return record.state;
  if (record.state.status === "failed") throw new NailModeError(record.state.errorMessage || "The run stopped after its permitted retry.", 409, record.state);
  if (record.activeTask !== null && record.activeAt !== null && Date.now() - record.activeAt.getTime() < RUN_LEASE_TTL_MS) throw new NailModeError("An image is still finishing. Wait before resuming.", 409, record.state);
  let state = record.state;
  const interrupted = state.tasks.find(task => task.status === "generating");
  if (interrupted) {
    const singleAttemptRevision = state.revision?.kind === "main-shape-rose-reference" && interrupted.id === "step-main-shape";
    const hasRetry = !singleAttemptRevision && interrupted.attempts < NAIL_MODE_MAX_TASK_ATTEMPTS;
    const message = hasRetry ? `Generation ${interrupted.title} was interrupted; one retry remains.` : singleAttemptRevision ? `Generation ${interrupted.title} was interrupted on its only authorized attempt. No later images were generated.` : `Generation ${interrupted.title} was interrupted on its final attempt. No later images were generated.`;
    state = {
      ...state,
      status: hasRetry ? "ready" : "failed",
      errorMessage: hasRetry ? null : message,
      tasks: state.tasks.map(task => task.id === interrupted.id ? { ...task, status: hasRetry ? "pending" : "failed", error: message } : task),
      updatedAt: new Date().toISOString(),
    };
  } else {
    state = { ...state, status: "ready", errorMessage: null, updatedAt: new Date().toISOString() };
  }
  if (!await updateNailModeRunRecord(id, { state, stopRequested: false, activeTask: null, activeAt: null, activeToken: null }, { leaseAvailableBefore: new Date(Date.now() - RUN_LEASE_TTL_MS) })) throw new NailModeError("The run changed before recovery completed. Reload the saved run.", 409, (await loadRecord(id)).state);
  return state;
}

function escapeXml(value: string): string { return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\"/g, "&quot;").replace(/'/g, "&apos;"); }
function svgDoc(contents: string): Buffer { return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${NAIL_MODE_PRINT_WIDTH}" height="${NAIL_MODE_PRINT_HEIGHT}" viewBox="0 0 ${NAIL_MODE_PRINT_WIDTH} ${NAIL_MODE_PRINT_HEIGHT}">${contents}</svg>`); }
function eyebrow(y = 175): string { return `<text x="1275" y="${y}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="42" font-weight="700" letter-spacing="7" fill="#6f1d37">BORO MANOR · NAIL MODE</text>`; }
export function buildNailModePageHeaderSvg(title: string, titleY = 355): string { return `${eyebrow()}<text x="1275" y="${titleY}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="82" font-weight="700" fill="#17141b">${escapeXml(title)}</text>`; }
function wrapWords(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (line && `${line} ${word}`.length > maxChars) { lines.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}
function textLines(text: string, x: number, y: number, maxChars: number, fontSize: number, lineHeight: number, color = "#29242a", weight = 400): string {
  return wrapWords(text, maxChars).map((line, index) => `<text x="${x}" y="${y + index * lineHeight}" font-family="Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="${weight}" fill="${color}">${escapeXml(line)}</text>`).join("");
}
async function normalizedImage(bytes: Buffer): Promise<Buffer> {
  return sharp(bytes).rotate().flatten({ background: "#ffffff" }).png().toBuffer();
}
async function motifAtSize(bytes: Buffer, size: number): Promise<Buffer> {
  const trimmed = await sharp(bytes).flatten({ background: "#ffffff" }).trim({ background: { r: 255, g: 255, b: 255, alpha: 1 }, threshold: 10 }).png().toBuffer();
  return sharp(trimmed).resize(size, size, { fit: "contain", background: "#ffffff" }).png().toBuffer();
}
function instructionsPage(): Buffer {
  const waterslide = [
    "Print at actual size on waterslide decal paper matched to your printer. Follow the paper's printer-specific directions.",
    "For inkjet prints, spray the printed sheet with clear coat spray and let it dry completely before cutting or soaking. This protects the ink from water and top coat.",
    "Cut close around each design. Soak and slide the decal according to the paper's directions; position it on the nail and smooth out water and air.",
    "Let the decal dry fully, then seal it with clear top coat. Check that your decal paper is compatible with the top coat you use.",
  ];
  const sticker = [
    "Print at actual size on clear sticker paper matched to your printer. Let the ink dry as directed for the paper.",
    "Cut close around each design, peel away the backing, and place the sticker on a clean, dry nail.",
    "Press the edges smooth, then seal with clear top coat if compatible with the sticker paper.",
  ];
  let y = 600;
  let body = `<rect width="100%" height="100%" fill="#fffdfd"/>${buildNailModePageHeaderSvg("Print & apply", 350)}`;
  body += `<rect x="145" y="455" width="2260" height="92" rx="18" fill="#f3e8ec"/><text x="205" y="516" font-family="Arial, Helvetica, sans-serif" font-size="50" font-weight="700" fill="#6f1d37">WATERSLIDE DECAL PAPER</text>`;
  y = 610;
  for (let index = 0; index < waterslide.length; index++) {
    const lines = wrapWords(waterslide[index], 82);
    body += `<circle cx="190" cy="${y - 14}" r="30" fill="#6f1d37"/><text x="190" y="${y - 3}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="34" font-weight="700" fill="#fff">${index + 1}</text>`;
    body += textLines(waterslide[index], 255, y, 82, 34, 45, "#29242a");
    y += Math.max(150, lines.length * 48 + 62);
  }
  body += `<rect x="145" y="${y}" width="2260" height="92" rx="18" fill="#f3e8ec"/><text x="205" y="${y + 61}" font-family="Arial, Helvetica, sans-serif" font-size="50" font-weight="700" fill="#6f1d37">CLEAR STICKER PAPER</text>`;
  y += 145;
  for (let index = 0; index < sticker.length; index++) {
    const lines = wrapWords(sticker[index], 82);
    body += `<circle cx="190" cy="${y - 14}" r="30" fill="#6f1d37"/><text x="190" y="${y - 3}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="34" font-weight="700" fill="#fff">${index + 1}</text>`;
    body += textLines(sticker[index], 255, y, 82, 34, 45, "#29242a");
    y += Math.max(140, lines.length * 48 + 46);
  }
  body += `<text x="1275" y="3150" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="28" fill="#6b6269">Use generic paper types only · Confirm compatibility with your printer and top coat</text>`;
  return svgDoc(body);
}
function designSheetSvg(plan: NailModePlan, lineArt: boolean): Buffer {
  const title = lineArt ? "Color-your-own designs" : "Full-color decal designs";
  const subtitle = lineArt ? "Trace or fill each bold outline with your polish" : "Ten gothic motifs · three size options each";
  let body = `<rect width="100%" height="100%" fill="#ffffff"/>${buildNailModePageHeaderSvg(title, 350)}<text x="1275" y="430" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="34" fill="#4a4148">${escapeXml(subtitle)}</text>`;
  const columns = [{ x: 1090, label: "16 mm" }, { x: 1510, label: "12 mm" }, { x: 1925, label: "9 mm" }];
  for (const column of columns) body += `<text x="${column.x}" y="500" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="30" font-weight="700" fill="#6f1d37">${column.label}</text>`;
  for (let index = 0; index < plan.designs.length; index++) {
    const rowTop = 545 + index * 240;
    if (index % 2 === 1) body += `<rect x="110" y="${rowTop}" width="2330" height="230" fill="#fbf8f9"/>`;
    body += `<text x="175" y="${rowTop + 116}" font-family="Arial, Helvetica, sans-serif" font-size="31" font-weight="700" fill="#29242a">${String(index + 1).padStart(2, "0")} · ${escapeXml(plan.designs[index].name)}</text>`;
    body += `<line x1="105" y1="${rowTop + 230}" x2="2445" y2="${rowTop + 230}" stroke="#e8dfe3" stroke-width="2"/>`;
  }
  body += `<text x="1275" y="3060" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="29" fill="#6b6269">Size labels show the design's longest side · Print at actual size</text>`;
  return svgDoc(body);
}
async function composeDesignSheet(plan: NailModePlan, lineArt: boolean, motifs: Buffer[]): Promise<Buffer> {
  if (motifs.length !== NAIL_MODE_DESIGNS.length) throw new Error("The design sheet needs all ten approved motif sources.");
  const base = await sharp(designSheetSvg(plan, lineArt)).png().toBuffer();
  const sizes = [190, 142, 106];
  const columns = [1090, 1510, 1925];
  const overlays: Array<{ input: Buffer; left: number; top: number }> = [];
  for (let index = 0; index < motifs.length; index++) {
    const rowTop = 545 + index * 240;
    for (let col = 0; col < sizes.length; col++) {
      const size = sizes[col];
      overlays.push({ input: await motifAtSize(motifs[index], size), left: Math.round(columns[col] - size / 2), top: Math.round(rowTop + 112 - size / 2) });
    }
  }
  return sharp(base).composite(overlays).png().toBuffer();
}
function practiceChartSvg(): Buffer {
  let body = `<rect width="100%" height="100%" fill="#ffffff"/>${buildNailModePageHeaderSvg("Blank nail practice chart", 350)}<text x="1275" y="430" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="34" fill="#4a4148">Sketch a motif or test colors in each nail</text>`;
  for (let index = 0; index < 10; index++) {
    const col = index % 5;
    const row = Math.floor(index / 5);
    const x = 280 + col * 500;
    const y = 700 + row * 1170;
    body += `<path d="M ${x} ${y + 180} C ${x} ${y + 70}, ${x + 55} ${y}, ${x + 150} ${y} C ${x + 245} ${y}, ${x + 300} ${y + 70}, ${x + 300} ${y + 180} L ${x + 300} ${y + 700} C ${x + 300} ${y + 830}, ${x + 245} ${y + 900}, ${x + 150} ${y + 900} C ${x + 55} ${y + 900}, ${x} ${y + 830}, ${x} ${y + 700} Z" fill="#fff" stroke="#8c7d86" stroke-width="9"/>`;
    body += `<text x="${x + 150}" y="${y + 1000}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="38" fill="#6b6269">NAIL ${String(index + 1).padStart(2, "0")}</text>`;
  }
  return svgDoc(body);
}
async function imagePage(title: string, art: Buffer, subtitle: string, kind: "cover" | "step"): Promise<Buffer> {
  const image = await normalizedImage(art);
  const baseSvg = kind === "cover"
    ? `<rect width="100%" height="100%" fill="#fffdfd"/><rect x="105" y="95" width="2340" height="3120" rx="38" fill="#fff" stroke="#e8dfe3" stroke-width="4"/>${buildNailModePageHeaderSvg(title, 365)}<text x="1275" y="455" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="38" fill="#4a4148">${escapeXml(subtitle)}</text><rect x="235" y="560" width="2080" height="2150" rx="26" fill="#f7f3f5"/><text x="1275" y="2990" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="34" fill="#6b6269">10 gothic decals · full-color + color-your-own · five nail-art steps</text>`
    : `<rect width="100%" height="100%" fill="#ffffff"/>${buildNailModePageHeaderSvg(title, 355)}<text x="1275" y="450" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="36" fill="#4a4148">${escapeXml(subtitle)}</text><rect x="210" y="560" width="2130" height="2260" rx="30" fill="#fffdfd" stroke="#e8dfe3" stroke-width="3"/><text x="1275" y="3050" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="29" fill="#6b6269">One layer at a time · follow the numbered order</text>`;
  const left = kind === "cover" ? 290 : 285;
  const top = kind === "cover" ? 590 : 600;
  const width = kind === "cover" ? 1970 : 1980;
  const height = kind === "cover" ? 2080 : 2140;
  const base = await sharp(svgDoc(baseSvg)).png().toBuffer();
  const resized = await sharp(image).resize(width, height, { fit: "contain", background: "#ffffff" }).png().toBuffer();
  return sharp(base).composite([{ input: resized, left, top }]).png().toBuffer();
}
export async function buildNailModeProductPagesFromSources(state: NailModeRunState, sources: Buffer[]): Promise<Array<{ title: string; bytes: Buffer }>> {
  if (sources.length !== state.tasks.length) throw new Error("The number of private source images does not match the saved run.");
  const pages: Array<{ title: string; bytes: Buffer }> = [];
  pages.push({ title: "Cover", bytes: await imagePage(state.plan.productName, sources[0], "A printable gothic nail-art kit", "cover") });
  pages.push({ title: "Print & Apply Instructions", bytes: await sharp(instructionsPage()).png().toBuffer() });
  const colorStart = 1;
  const lineStart = 1 + NAIL_MODE_DESIGNS.length;
  const colorMotifs = sources.slice(colorStart, lineStart);
  const lineMotifs = sources.slice(lineStart, lineStart + NAIL_MODE_DESIGNS.length);
  pages.push({ title: "Full-Color Decal Sheet", bytes: await composeDesignSheet(state.plan, false, colorMotifs) });
  pages.push({ title: "Color-Your-Own Line-Art Sheet", bytes: await composeDesignSheet(state.plan, true, lineMotifs) });
  const stepStart = 1 + NAIL_MODE_DESIGNS.length * 2;
  for (let index = 0; index < state.plan.steps.length; index++) {
    const step = state.plan.steps[index];
    pages.push({ title: `Step ${String(index + 1).padStart(2, "0")} · ${step.title}`, bytes: await imagePage(`STEP ${String(index + 1).padStart(2, "0")} · ${step.title}`, sources[stepStart + index], step.instruction, "step") });
  }
  pages.push({ title: "Blank Nail Practice Chart", bytes: await sharp(practiceChartSvg()).png().toBuffer() });
  if (pages.length !== NAIL_MODE_PRODUCT_PAGE_COUNT) throw new Error("The Nail Mode pilot must assemble to exactly ten printable pages.");
  return pages;
}
async function buildProductPages(state: NailModeRunState): Promise<Array<{ title: string; bytes: Buffer }>> {
  const sources = await Promise.all(state.tasks.map((task, index) => {
    if (!task.imageUrl || !task.reviewApproved) throw new Error(`Review and approve ${task.title} before assembling the kit.`);
    return getPrivateNailModeSourceImage(state.id, index + 1, task.sourceVersion ?? 1);
  }));
  return buildNailModeProductPagesFromSources(state, sources);
}
export async function buildNailModePdfUnderLimit(pages: Array<{ title: string; bytes: Buffer }>): Promise<Buffer> {
  for (const quality of [84, 78, 72, 66, 60]) {
    const pdfPages = await Promise.all(pages.map(async page => ({ imageBuffer: await sharp(page.bytes).flatten({ background: "#ffffff" }).jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:2:0" }).toBuffer() })));
    const pdf = await assemblePdf(pdfPages, "off", false, PRINT_PAGE_SIZE_POINTS);
    if (pdf.byteLength < NAIL_MODE_PDF_MAX_BYTES) return pdf;
  }
  throw new Error("The assembled Nail Mode PDF exceeds 20 MB after compression. Review the art before exporting.");
}
export async function finalizeNailModeRun(id: string): Promise<NailModeRunState> {
  const initial = await loadRecord(id);
  if (initial.state.status === "complete") return initial.state;
  const taskNumber = initial.state.tasks.length + 1;
  const token = await acquireLease(id, taskNumber);
  const heartbeat = startHeartbeat(id, token);
  try {
    let record = await loadRecord(id);
    if (record.activeToken !== token) throw new NailModeError("Another Nail Mode action is active. Wait before assembling.", 409, record.state);
    if (record.state.status === "complete") return record.state;
    if (record.state.tasks.some(task => task.status !== "complete" || !task.reviewApproved)) throw new NailModeError("Review and approve every image before assembling the kit.", 409, record.state);
    heartbeat.assertActive();
    const pages = await buildProductPages(record.state);
    const assets: NailModeRunState["pageAssets"] = [];
    for (let index = 0; index < pages.length; index++) {
      heartbeat.assertActive();
      const page = pages[index];
      const filename = `${record.state.filename.replace(/\.pdf$/i, "")}-page-${String(index + 1).padStart(2, "0")}.png`;
      await putPrivateNailModePagePng(id, index + 1, page.bytes);
      assets.push({ pageNumber: index + 1, title: page.title, filename, pngUrl: pageUrl(id, index + 1) });
    }
    heartbeat.assertActive();
    const pdf = await buildNailModePdfUnderLimit(pages);
    heartbeat.assertActive();
    await putPrivateNailModePdf(id, pdf);
    record = await loadRecord(id);
    if (record.activeToken !== token) throw new NailModeError("The assembly lease expired before the kit could be committed.", 409, record.state);
    const complete: NailModeRunState = { ...record.state, status: "complete", pageAssets: assets, pdfUrl: pdfUrl(id), errorMessage: null, updatedAt: new Date().toISOString() };
    if (!await updateNailModeRunRecord(id, { state: complete }, { activeToken: token })) throw new NailModeError("The assembled kit could not be committed to the saved run.", 503, record.state);
    return complete;
  } catch (error) {
    if (error instanceof NailModeError && error.statusCode === 409) throw error;
    const message = error instanceof Error ? error.message : "Nail Mode assembly failed.";
    const latest = await loadRecord(id);
    if (latest.state.status === "complete") return latest.state;
    if (latest.activeToken !== token) throw new NailModeError(message, 409, latest.state);
    const ready = { ...latest.state, status: "ready" as const, errorMessage: message, updatedAt: new Date().toISOString() };
    if (!await updateNailModeRunRecord(id, { state: ready }, { activeToken: token })) throw new NailModeError(message, 503, latest.state);
    throw new NailModeError(message, 500, ready);
  } finally {
    heartbeat.stop();
    await releaseLease(id, token).catch(() => undefined);
  }
}
export const nailModeGenerationSettings = {
  styleLock: NAIL_MODE_PLAN_STYLE_LOCK(),
  apiImageSize: NAIL_MODE_API_IMAGE_SIZE,
  coverImageSize: NAIL_MODE_COVER_IMAGE_SIZE,
  printSize: `${NAIL_MODE_PRINT_WIDTH}x${NAIL_MODE_PRINT_HEIGHT}`,
  pageSizePreset: NAIL_MODE_PAGE_SIZE_PRESET,
  generatedImages: NAIL_MODE_GENERATED_IMAGE_COUNT,
  outputPages: NAIL_MODE_PRODUCT_PAGE_COUNT,
};
function NAIL_MODE_PLAN_STYLE_LOCK(): string { return buildDefaultNailModePlan().styleLock; }
