import { Router, type Request, type Response } from "express";
import type { MakeupMapRunState } from "@shared/makeupMap";
import { CharacterLockStoreError, getCharacterLock, listCharacterLocks } from "./characterLockStore";
import {
  getPrivateCharacterLockImage,
  getPrivateMakeupMapPagePng,
  getPrivateMakeupMapPdf,
  getPrivateMakeupMapSourceImage,
} from "./makeupMapPrivateStorage";
import { MakeupMapStoreError } from "./makeupMapStore";
import {
  MakeupMapError,
  createMakeupMapPlan,
  createMakeupMapRun,
  finalizeMakeupMapRun,
  generateMakeupMapTaskAttempt,
  getLatestMakeupMapRun,
  getMakeupMapRun,
  replaceCompletedMakeupMapTask,
  resumeMakeupMapRun,
  stopMakeupMapRun,
} from "./generators/makeupMap";

export const makeupMapRouter = Router();
function sourceImageUrl(runId: string, taskNumber: number): string {
  return `/api/makeup-map/runs/${encodeURIComponent(runId)}/source/${taskNumber}`;
}
function pageImageUrl(runId: string, pageNumber: number): string {
  return `/api/makeup-map/runs/${encodeURIComponent(runId)}/pages/${pageNumber}`;
}
function pdfDownloadUrl(runId: string): string {
  return `/api/makeup-map/runs/${encodeURIComponent(runId)}/pdf`;
}
function clientSafeRun(state: MakeupMapRunState): MakeupMapRunState {
  return {
    ...state,
    referenceImagePath: null,
    tasks: state.tasks.map((task, index) => ({
      ...task,
      imageUrl: task.imageUrl === sourceImageUrl(state.id, index + 1) ? task.imageUrl : undefined,
    })),
    pageAssets: state.pageAssets.filter(asset => asset.pngUrl === pageImageUrl(state.id, asset.pageNumber)),
    pdfUrl: state.pdfUrl === pdfDownloadUrl(state.id) ? state.pdfUrl : null,
  };
}
function sendError(res: Response, error: unknown): void {
  if (error instanceof MakeupMapStoreError || error instanceof CharacterLockStoreError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  if (error instanceof MakeupMapError) {
    res.status(error.statusCode).json({
      error: error.message,
      ...(error.run ? { run: clientSafeRun(error.run) } : {}),
    });
    return;
  }
  res.status(500).json({ error: error instanceof Error ? error.message : "Makeup Map request failed." });
}
function sendPrivateAsset(res: Response, bytes: Buffer, mimeType: "image/png" | "application/pdf", filename: string, attachment = false): void {
  const safeFilename = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  res
    .status(200)
    .set({
      "Content-Type": mimeType,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": `${attachment ? "attachment" : "inline"}; filename="${safeFilename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    })
    .send(bytes);
}
function isSafeId(value: string): boolean {
  return /^[a-zA-Z0-9_-]{1,80}$/.test(value);
}
function sendAssetNotFound(res: Response): void {
  res.status(404).json({ error: "Makeup Map asset not found." });
}

makeupMapRouter.get("/api/character-locks/:id/image", async (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    if (!isSafeId(id)) { sendAssetNotFound(res); return; }
    const lock = await getCharacterLock(id);
    if (!lock || lock.id !== id || lock.status !== "ready" || lock.imagePath !== `characters/${id}/face-lock.png`) {
      sendAssetNotFound(res);
      return;
    }
    const bytes = await getPrivateCharacterLockImage(lock.imagePath);
    sendPrivateAsset(res, bytes, "image/png", `${id}-face-lock.png`);
  } catch (error) {
    sendError(res, error);
  }
});

makeupMapRouter.get("/api/character-locks", async (_req: Request, res: Response) => {
  try {
    const locks = await listCharacterLocks();
    res.json({ locks: locks.map(lock => ({ id: lock.id, name: lock.name, description: lock.description, status: lock.status, createdAt: lock.createdAt, updatedAt: lock.updatedAt })) });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.get("/api/character-locks/:id", async (req: Request, res: Response) => {
  try {
    const lock = await getCharacterLock(req.params.id);
    if (!lock || lock.status !== "ready") {
      res.status(404).json({ error: "Character Lock not found." });
      return;
    }
    res.json({ lock: { id: lock.id, name: lock.name, description: lock.description, status: lock.status, createdAt: lock.createdAt, updatedAt: lock.updatedAt } });
  } catch (error) {
    sendError(res, error);
  }
});

makeupMapRouter.post("/api/makeup-map/plan", (req: Request, res: Response) => {
  try {
    res.json(createMakeupMapPlan(req.body));
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.post("/api/makeup-map/runs", async (req: Request, res: Response) => {
  try {
    res.status(201).json({ run: clientSafeRun(await createMakeupMapRun(req.body)) });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.get("/api/makeup-map/runs/latest", async (_req: Request, res: Response) => {
  try {
    const run = await getLatestMakeupMapRun();
    res.json({ run: run ? clientSafeRun(run) : null });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.get("/api/makeup-map/runs/:id", async (req: Request, res: Response) => {
  try {
    res.json({ run: clientSafeRun(await getMakeupMapRun(req.params.id)) });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.get("/api/makeup-map/runs/:id/source/:taskNumber", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const rawTaskNumber = req.params.taskNumber;
    if (!isSafeId(id) || !/^[1-9][0-9]*$/.test(rawTaskNumber)) { sendAssetNotFound(res); return; }
    const taskNumber = Number(rawTaskNumber);
    const run = await getMakeupMapRun(id);
    const task = Number.isSafeInteger(taskNumber) ? run.tasks[taskNumber - 1] : undefined;
    const expectedUrl = `/api/makeup-map/runs/${encodeURIComponent(id)}/source/${taskNumber}`;
    if (run.id !== id || !task || (task.status !== "complete" && task.status !== "replacing") || task.imageUrl !== expectedUrl) {
      sendAssetNotFound(res);
      return;
    }
    const bytes = await getPrivateMakeupMapSourceImage(id, taskNumber, task.sourceVersion ?? 1);
    sendPrivateAsset(res, bytes, "image/png", `${id}-source-${String(taskNumber).padStart(2, "0")}.png`);
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.get("/api/makeup-map/runs/:id/pages/:pageNumber", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const rawPageNumber = req.params.pageNumber;
    if (!isSafeId(id) || !/^[1-9][0-9]*$/.test(rawPageNumber)) { sendAssetNotFound(res); return; }
    const pageNumber = Number(rawPageNumber);
    const run = await getMakeupMapRun(id);
    const asset = run.pageAssets.find(candidate => candidate.pageNumber === pageNumber);
    const expectedUrl = `/api/makeup-map/runs/${encodeURIComponent(id)}/pages/${pageNumber}`;
    if (run.id !== id || run.status !== "complete" || !asset || asset.pngUrl !== expectedUrl) {
      sendAssetNotFound(res);
      return;
    }
    const bytes = await getPrivateMakeupMapPagePng(id, pageNumber);
    sendPrivateAsset(res, bytes, "image/png", asset.filename);
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.get("/api/makeup-map/runs/:id/pdf", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!isSafeId(id)) { sendAssetNotFound(res); return; }
    const run = await getMakeupMapRun(id);
    const expectedUrl = `/api/makeup-map/runs/${encodeURIComponent(id)}/pdf`;
    if (run.id !== id || run.status !== "complete" || run.pdfUrl !== expectedUrl) {
      sendAssetNotFound(res);
      return;
    }
    const bytes = await getPrivateMakeupMapPdf(id);
    sendPrivateAsset(res, bytes, "application/pdf", run.filename, true);
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.post("/api/makeup-map/runs/:id/stop", async (req: Request, res: Response) => {
  try {
    res.json({ run: clientSafeRun(await stopMakeupMapRun(req.params.id)) });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.post("/api/makeup-map/runs/:id/resume", async (req: Request, res: Response) => {
  try {
    res.json({ run: clientSafeRun(await resumeMakeupMapRun(req.params.id)) });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.post("/api/makeup-map/runs/:id/tasks/:taskNumber/attempt", async (req: Request, res: Response) => {
  try {
    const taskNumber = Number(req.params.taskNumber);
    res.json({ run: clientSafeRun(await generateMakeupMapTaskAttempt(req.params.id, taskNumber)) });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.post("/api/makeup-map/runs/:id/tasks/:taskNumber/replace", async (req: Request, res: Response) => {
  try {
    const taskNumber = Number(req.params.taskNumber);
    if (!/^[1-9][0-9]*$/.test(req.params.taskNumber) || !Number.isSafeInteger(taskNumber)) {
      res.status(400).json({ error: "The Makeup Map task number is invalid." });
      return;
    }
    res.json({ run: clientSafeRun(await replaceCompletedMakeupMapTask(req.params.id, taskNumber)) });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.post("/api/makeup-map/runs/:id/finalize", async (req: Request, res: Response) => {
  try {
    res.json({ run: clientSafeRun(await finalizeMakeupMapRun(req.params.id)) });
  } catch (error) {
    sendError(res, error);
  }
});
