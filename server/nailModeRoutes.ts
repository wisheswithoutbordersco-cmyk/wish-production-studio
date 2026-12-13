import { Router, type Request, type Response } from "express";
import { NAIL_MODE_MAX_REFERENCE_BYTES, type NailModeRunRevision, type NailModeRunState } from "@shared/nailMode";
import { getPrivateNailModePagePng, getPrivateNailModePdf, getPrivateNailModeSourceImage } from "./nailModePrivateStorage";
import { NailModeStoreError } from "./nailModeStore";
import {
  approveNailModeTask,
  createNailModePlan,
  createNailModeRun,
  finalizeNailModeRun,
  forkNailModeMainShapeRevision,
  generateNailModeTaskAttempt,
  getLatestNailModeRun,
  getNailModeRun,
  NailModeError,
  resumeNailModeRun,
  retrySpiderLineArtTask,
  stopNailModeRun,
} from "./generators/nailMode";

export const nailModeRouter = Router();
function sourceUrl(runId: string, taskNumber: number, sourceVersion = 1): string {
  const path = `/api/nail-mode/runs/${encodeURIComponent(runId)}/source/${taskNumber}`;
  return sourceVersion > 1 ? `${path}?v=${sourceVersion}` : path;
}
function pageUrl(runId: string, pageNumber: number): string { return `/api/nail-mode/runs/${encodeURIComponent(runId)}/pages/${pageNumber}`; }
function pdfUrl(runId: string): string { return `/api/nail-mode/runs/${encodeURIComponent(runId)}/pdf`; }
function clientSafeRun(state: NailModeRunState): NailModeRunState {
  return {
    ...state,
    tasks: state.tasks.map((task, index) => ({
      ...task,
      imageUrl: task.imageUrl === sourceUrl(state.id, index + 1, task.sourceVersion ?? 1) ? task.imageUrl : undefined,
    })),
    pageAssets: state.pageAssets.filter(asset => asset.pngUrl === pageUrl(state.id, asset.pageNumber)),
    pdfUrl: state.pdfUrl === pdfUrl(state.id) ? state.pdfUrl : null,
  };
}
function sendError(res: Response, error: unknown): void {
  if (error instanceof NailModeStoreError) { res.status(error.statusCode).json({ error: error.message }); return; }
  if (error instanceof NailModeError) {
    res.status(error.statusCode).json({ error: error.message, ...(error.run ? { run: clientSafeRun(error.run) } : {}) });
    return;
  }
  res.status(500).json({ error: error instanceof Error ? error.message : "Nail Mode request failed." });
}
function isSafeId(value: string): boolean { return /^[a-zA-Z0-9_-]{1,80}$/.test(value); }
function sendAsset(res: Response, bytes: Buffer, mimeType: "image/png" | "application/pdf", filename: string, attachment = false): void {
  const safeFilename = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  res.status(200).set({
    "Content-Type": mimeType,
    "Content-Length": String(bytes.byteLength),
    "Content-Disposition": `${attachment ? "attachment" : "inline"}; filename="${safeFilename}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  }).send(bytes);
}
function notFound(res: Response): void { res.status(404).json({ error: "Nail Mode asset not found." }); }

nailModeRouter.post("/api/nail-mode/plan", (req: Request, res: Response) => {
  try { res.json(createNailModePlan(req.body)); }
  catch (error) { sendError(res, error); }
});
nailModeRouter.post("/api/nail-mode/runs", async (req: Request, res: Response) => {
  try { res.status(201).json({ run: clientSafeRun(await createNailModeRun(req.body)) }); }
  catch (error) { sendError(res, error); }
});
nailModeRouter.get("/api/nail-mode/runs/latest", async (_req: Request, res: Response) => {
  try { const run = await getLatestNailModeRun(); res.json({ run: run ? clientSafeRun(run) : null }); }
  catch (error) { sendError(res, error); }
});
nailModeRouter.get("/api/nail-mode/runs/:id", async (req: Request, res: Response) => {
  try { res.json({ run: clientSafeRun(await getNailModeRun(req.params.id)) }); }
  catch (error) { sendError(res, error); }
});
nailModeRouter.post("/api/nail-mode/runs/:id/fork-main-shape", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const referenceBase64 = req.body?.referenceBase64;
    const referenceMimeType = req.body?.referenceMimeType as NailModeRunRevision["referenceMimeType"] | undefined;
    const maxBase64Length = Math.ceil(NAIL_MODE_MAX_REFERENCE_BYTES / 3) * 4;
    if (!isSafeId(id)) { notFound(res); return; }
    if (typeof referenceBase64 !== "string" || referenceBase64.length === 0 || referenceBase64.length > maxBase64Length || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(referenceBase64)) {
      res.status(400).json({ error: "Choose a valid rose reference image no larger than 4 MB." });
      return;
    }
    if (!["image/jpeg", "image/png", "image/webp"].includes(referenceMimeType ?? "")) {
      res.status(400).json({ error: "The rose reference must be a JPEG, PNG, or WebP image." });
      return;
    }
    const bytes = Buffer.from(referenceBase64, "base64");
    if (bytes.byteLength > NAIL_MODE_MAX_REFERENCE_BYTES || bytes.toString("base64") !== referenceBase64) {
      res.status(400).json({ error: "The rose reference image data is invalid or exceeds the 4 MB limit." });
      return;
    }
    const result = await forkNailModeMainShapeRevision(id, bytes, referenceMimeType!);
    res.status(201).json({ run: clientSafeRun(result.run), revisionEstimate: result.estimate });
  } catch (error) { sendError(res, error); }
});
nailModeRouter.get("/api/nail-mode/runs/:id/source/:taskNumber", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const raw = req.params.taskNumber;
    if (!isSafeId(id) || !/^[1-9][0-9]*$/.test(raw)) { notFound(res); return; }
    const taskNumber = Number(raw);
    const run = await getNailModeRun(id);
    const task = Number.isSafeInteger(taskNumber) ? run.tasks[taskNumber - 1] : undefined;
    if (run.id !== id || !task || !task.sourceVersion || (task.status !== "complete" && task.status !== "generating") || task.imageUrl !== sourceUrl(id, taskNumber, task.sourceVersion)) { notFound(res); return; }
    const bytes = await getPrivateNailModeSourceImage(id, taskNumber, task.sourceVersion);
    sendAsset(res, bytes, "image/png", `${id}-source-${String(taskNumber).padStart(2, "0")}.png`);
  } catch (error) { sendError(res, error); }
});
nailModeRouter.get("/api/nail-mode/runs/:id/pages/:pageNumber", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const raw = req.params.pageNumber;
    if (!isSafeId(id) || !/^[1-9][0-9]*$/.test(raw)) { notFound(res); return; }
    const pageNumber = Number(raw);
    const run = await getNailModeRun(id);
    const asset = run.pageAssets.find(candidate => candidate.pageNumber === pageNumber);
    if (run.id !== id || run.status !== "complete" || !asset || asset.pngUrl !== pageUrl(id, pageNumber)) { notFound(res); return; }
    sendAsset(res, await getPrivateNailModePagePng(id, pageNumber), "image/png", asset.filename);
  } catch (error) { sendError(res, error); }
});
nailModeRouter.get("/api/nail-mode/runs/:id/pdf", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!isSafeId(id)) { notFound(res); return; }
    const run = await getNailModeRun(id);
    if (run.id !== id || run.status !== "complete" || run.pdfUrl !== pdfUrl(id)) { notFound(res); return; }
    sendAsset(res, await getPrivateNailModePdf(id), "application/pdf", run.filename, true);
  } catch (error) { sendError(res, error); }
});
nailModeRouter.post("/api/nail-mode/runs/:id/stop", async (req: Request, res: Response) => {
  try { res.json({ run: clientSafeRun(await stopNailModeRun(req.params.id)) }); }
  catch (error) { sendError(res, error); }
});
nailModeRouter.post("/api/nail-mode/runs/:id/resume", async (req: Request, res: Response) => {
  try { res.json({ run: clientSafeRun(await resumeNailModeRun(req.params.id)) }); }
  catch (error) { sendError(res, error); }
});
nailModeRouter.post("/api/nail-mode/runs/:id/tasks/:taskNumber/attempt", async (req: Request, res: Response) => {
  try {
    const raw = req.params.taskNumber;
    const taskNumber = Number(raw);
    if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(taskNumber)) { res.status(400).json({ error: "The Nail Mode task number is invalid." }); return; }
    res.json({ run: clientSafeRun(await generateNailModeTaskAttempt(req.params.id, taskNumber)) });
  } catch (error) { sendError(res, error); }
});
nailModeRouter.post("/api/nail-mode/runs/:id/tasks/:taskNumber/retry-spider", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!isSafeId(id) || req.params.taskNumber !== "18") {
      res.status(400).json({ error: "The Spider simplification retry is only available for task 18." });
      return;
    }
    res.json({ run: clientSafeRun(await retrySpiderLineArtTask(id, 18)) });
  } catch (error) { sendError(res, error); }
});
nailModeRouter.post("/api/nail-mode/runs/:id/tasks/:taskNumber/approve", async (req: Request, res: Response) => {
  try {
    const raw = req.params.taskNumber;
    const taskNumber = Number(raw);
    if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(taskNumber)) { res.status(400).json({ error: "The Nail Mode task number is invalid." }); return; }
    res.json({ run: clientSafeRun(await approveNailModeTask(req.params.id, taskNumber)) });
  } catch (error) { sendError(res, error); }
});
nailModeRouter.post("/api/nail-mode/runs/:id/finalize", async (req: Request, res: Response) => {
  try { res.json({ run: clientSafeRun(await finalizeNailModeRun(req.params.id)) }); }
  catch (error) { sendError(res, error); }
});
