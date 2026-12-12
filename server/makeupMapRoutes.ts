import { Router, type Request, type Response } from "express";
import { CharacterLockStoreError, getCharacterLock, listCharacterLocks } from "./characterLockStore";
import { MakeupMapStoreError } from "./makeupMapStore";
import {
  MakeupMapError,
  createMakeupMapPlan,
  createMakeupMapRun,
  finalizeMakeupMapRun,
  generateMakeupMapTaskAttempt,
  getLatestMakeupMapRun,
  getMakeupMapRun,
  resumeMakeupMapRun,
  stopMakeupMapRun,
} from "./generators/makeupMap";

export const makeupMapRouter = Router();
function sendError(res: Response, error: unknown): void {
  if (error instanceof MakeupMapStoreError || error instanceof CharacterLockStoreError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  if (error instanceof MakeupMapError) {
    res.status(error.statusCode).json({
      error: error.message,
      ...(error.run ? { run: error.run } : {}),
    });
    return;
  }
  res.status(500).json({ error: error instanceof Error ? error.message : "Makeup Map request failed." });
}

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
    res.status(201).json({ run: await createMakeupMapRun(req.body) });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.get("/api/makeup-map/runs/latest", async (_req: Request, res: Response) => {
  try {
    res.json({ run: await getLatestMakeupMapRun() });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.get("/api/makeup-map/runs/:id", async (req: Request, res: Response) => {
  try {
    res.json({ run: await getMakeupMapRun(req.params.id) });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.post("/api/makeup-map/runs/:id/stop", async (req: Request, res: Response) => {
  try {
    res.json({ run: await stopMakeupMapRun(req.params.id) });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.post("/api/makeup-map/runs/:id/resume", async (req: Request, res: Response) => {
  try {
    res.json({ run: await resumeMakeupMapRun(req.params.id) });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.post("/api/makeup-map/runs/:id/tasks/:taskNumber/attempt", async (req: Request, res: Response) => {
  try {
    const taskNumber = Number(req.params.taskNumber);
    res.json({ run: await generateMakeupMapTaskAttempt(req.params.id, taskNumber) });
  } catch (error) {
    sendError(res, error);
  }
});
makeupMapRouter.post("/api/makeup-map/runs/:id/finalize", async (req: Request, res: Response) => {
  try {
    res.json({ run: await finalizeMakeupMapRun(req.params.id) });
  } catch (error) {
    sendError(res, error);
  }
});
