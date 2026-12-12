import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MakeupMapRunState } from "@shared/makeupMap";
import { createOwnerGate } from "./_core/ownerGate";

const mocks = vi.hoisted(() => ({
  getCharacterLock: vi.fn(),
  listCharacterLocks: vi.fn(),
  getMakeupMapRun: vi.fn(),
  getPrivateCharacterLockImage: vi.fn(),
  getPrivateMakeupMapSourceImage: vi.fn(),
  getPrivateMakeupMapPagePng: vi.fn(),
  getPrivateMakeupMapPdf: vi.fn(),
  replaceCompletedMakeupMapTask: vi.fn(),
  noop: vi.fn(),
}));

vi.mock("./characterLockStore", () => ({
  CharacterLockStoreError: class CharacterLockStoreError extends Error { statusCode = 503; },
  getCharacterLock: mocks.getCharacterLock,
  listCharacterLocks: mocks.listCharacterLocks,
}));
vi.mock("./makeupMapStore", () => ({
  MakeupMapStoreError: class MakeupMapStoreError extends Error { statusCode = 503; },
}));
vi.mock("./makeupMapPrivateStorage", () => ({
  getPrivateCharacterLockImage: mocks.getPrivateCharacterLockImage,
  getPrivateMakeupMapSourceImage: mocks.getPrivateMakeupMapSourceImage,
  getPrivateMakeupMapPagePng: mocks.getPrivateMakeupMapPagePng,
  getPrivateMakeupMapPdf: mocks.getPrivateMakeupMapPdf,
}));
vi.mock("./generators/makeupMap", () => ({
  MakeupMapError: class MakeupMapError extends Error { statusCode = 500; run?: MakeupMapRunState; },
  MakeupMapStoreError: class MakeupMapStoreError extends Error { statusCode = 503; },
  createMakeupMapPlan: mocks.noop,
  createMakeupMapRun: mocks.noop,
  finalizeMakeupMapRun: mocks.noop,
  generateMakeupMapTaskAttempt: mocks.noop,
  getLatestMakeupMapRun: mocks.noop,
  getMakeupMapRun: mocks.getMakeupMapRun,
  resumeMakeupMapRun: mocks.noop,
  replaceCompletedMakeupMapTask: mocks.replaceCompletedMakeupMapTask,
  stopMakeupMapRun: mocks.noop,
}));

const { makeupMapRouter } = await import("./makeupMapRoutes");
const RUN_ID = "run_123";
const LOCK_ID = "lock_456";
const sourceUrl = `/api/makeup-map/runs/${RUN_ID}/source/1`;
const pageUrl = `/api/makeup-map/runs/${RUN_ID}/pages/1`;
const pdfUrl = `/api/makeup-map/runs/${RUN_ID}/pdf`;

function completeRun(): MakeupMapRunState {
  return {
    version: 1,
    id: RUN_ID,
    characterLockId: LOCK_ID,
    characterLockName: "Original Model",
    plan: {} as MakeupMapRunState["plan"],
    status: "complete",
    productPageCount: 11,
    generatedImageCount: 1,
    tasks: [{
      id: "face-lock",
      taskKind: "face-lock",
      pageNumber: 1,
      title: "Original face-lock chart",
      attempts: 1,
      status: "complete",
      imageUrl: sourceUrl,
      usage: [],
    }],
    pageAssets: [{ pageNumber: 1, title: "Cover", filename: "pilot-page-01.png", pngUrl: pageUrl }],
    pdfUrl,
    filename: "pilot.pdf",
    referenceImagePath: null,
    approvedAt: "2026-12-12T00:00:00.000Z",
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
    errorMessage: null,
  };
}

let server: Server;
let baseUrl: string;
beforeEach(async () => {
  vi.clearAllMocks();
  mocks.getCharacterLock.mockResolvedValue({
    id: LOCK_ID,
    name: "Original Model",
    description: "",
    modelPrompt: "",
    imagePath: `characters/${LOCK_ID}/face-lock.png`,
    status: "ready",
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
  });
  mocks.getMakeupMapRun.mockResolvedValue(completeRun());
  mocks.getPrivateCharacterLockImage.mockResolvedValue(Buffer.from("private-lock-image"));
  mocks.getPrivateMakeupMapSourceImage.mockResolvedValue(Buffer.from("private-source-image"));
  mocks.getPrivateMakeupMapPagePng.mockResolvedValue(Buffer.from("private-page-image"));
  mocks.getPrivateMakeupMapPdf.mockResolvedValue(Buffer.from("private-pdf"));

  const app = express();
  app.use(createOwnerGate(() => "private-test-password"));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(makeupMapRouter);
  server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

async function ownerCookie(): Promise<string> {
  const login = await fetch(`${baseUrl}/__owner/login`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password: "private-test-password" }),
    redirect: "manual",
  });
  expect(login.status).toBe(303);
  const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
  if (!cookie) throw new Error("Owner gate did not issue a session cookie.");
  return cookie;
}

describe("private Makeup Map asset routes", () => {
  it("blocks unauthenticated source-image requests and serves only after owner login", async () => {
    const denied = await fetch(`${baseUrl}${sourceUrl}`);
    expect(denied.status).toBe(401);
    expect(mocks.getMakeupMapRun).not.toHaveBeenCalled();
    expect(mocks.getPrivateMakeupMapSourceImage).not.toHaveBeenCalled();

    const cookie = await ownerCookie();
    const response = await fetch(`${baseUrl}${sourceUrl}`, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from("private-source-image"));
    expect(response.headers.get("content-type")).toContain("image/png");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toContain("inline");
    expect(mocks.getPrivateMakeupMapSourceImage).toHaveBeenCalledWith(RUN_ID, 1, 1);
  });

  it("serves only the committed versioned source pointer and keeps replacement reads private", async () => {
    const cookie = await ownerCookie();
    const replacement = completeRun();
    replacement.tasks[0]!.sourceVersion = 2;
    mocks.getMakeupMapRun.mockResolvedValueOnce(replacement);

    const response = await fetch(`${baseUrl}${sourceUrl}`, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.getPrivateMakeupMapSourceImage).toHaveBeenCalledWith(RUN_ID, 1, 2);
  });

  it("requires the owner session before the completed-page replacement route runs", async () => {
    mocks.replaceCompletedMakeupMapTask.mockResolvedValue(completeRun());
    const denied = await fetch(`${baseUrl}/api/makeup-map/runs/${RUN_ID}/tasks/3/replace`, { method: "POST" });
    expect(denied.status).toBe(401);
    expect(mocks.replaceCompletedMakeupMapTask).not.toHaveBeenCalled();

    const cookie = await ownerCookie();
    const allowed = await fetch(`${baseUrl}/api/makeup-map/runs/${RUN_ID}/tasks/3/replace`, {
      method: "POST",
      headers: { cookie },
    });
    expect(allowed.status).toBe(200);
    expect(mocks.replaceCompletedMakeupMapTask).toHaveBeenCalledWith(RUN_ID, 3);
  });

  it("does not serve stale public source URLs or incomplete exports", async () => {
    const cookie = await ownerCookie();
    const stale = completeRun();
    stale.tasks[0]!.imageUrl = "https://public.example/source.png";
    mocks.getMakeupMapRun.mockResolvedValueOnce(stale);

    const source = await fetch(`${baseUrl}${sourceUrl}`, { headers: { cookie } });
    expect(source.status).toBe(404);
    expect(mocks.getPrivateMakeupMapSourceImage).not.toHaveBeenCalled();

    const incomplete = completeRun();
    incomplete.status = "ready";
    mocks.getMakeupMapRun.mockResolvedValueOnce(incomplete);
    const page = await fetch(`${baseUrl}${pageUrl}`, { headers: { cookie } });
    expect(page.status).toBe(404);
    expect(mocks.getPrivateMakeupMapPagePng).not.toHaveBeenCalled();

    incomplete.pdfUrl = null;
    mocks.getMakeupMapRun.mockResolvedValueOnce(incomplete);
    const pdf = await fetch(`${baseUrl}${pdfUrl}`, { headers: { cookie } });
    expect(pdf.status).toBe(404);
    expect(mocks.getPrivateMakeupMapPdf).not.toHaveBeenCalled();
  });

  it("sanitizes legacy public URLs and private object keys from run API responses", async () => {
    const cookie = await ownerCookie();
    const legacy = completeRun();
    legacy.tasks[0]!.imageUrl = "https://public.example/source.png";
    legacy.pageAssets[0]!.pngUrl = "https://public.example/page.png";
    legacy.pdfUrl = "https://public.example/pilot.pdf";
    legacy.referenceImagePath = "run_123/look-reference.png";
    mocks.getMakeupMapRun.mockResolvedValueOnce(legacy);

    const response = await fetch(`${baseUrl}/api/makeup-map/runs/${RUN_ID}`, { headers: { cookie } });
    expect(response.status).toBe(200);
    const body = await response.json() as { run: MakeupMapRunState };
    expect(body.run.tasks[0]?.imageUrl).toBeUndefined();
    expect(body.run.pageAssets).toEqual([]);
    expect(body.run.pdfUrl).toBeNull();
    expect(body.run.referenceImagePath).toBeNull();
    expect(JSON.stringify(body)).not.toContain("https://public.example");
    expect(JSON.stringify(body)).not.toContain("look-reference.png");
  });

  it("serves completed page PNGs and PDFs through private readers with safe response headers", async () => {
    const cookie = await ownerCookie();
    const page = await fetch(`${baseUrl}${pageUrl}`, { headers: { cookie } });
    expect(page.status).toBe(200);
    expect(Buffer.from(await page.arrayBuffer())).toEqual(Buffer.from("private-page-image"));
    expect(page.headers.get("content-type")).toContain("image/png");
    expect(mocks.getPrivateMakeupMapPagePng).toHaveBeenCalledWith(RUN_ID, 1);

    const pdf = await fetch(`${baseUrl}${pdfUrl}`, { headers: { cookie } });
    expect(pdf.status).toBe(200);
    expect(Buffer.from(await pdf.arrayBuffer())).toEqual(Buffer.from("private-pdf"));
    expect(pdf.headers.get("content-type")).toContain("application/pdf");
    expect(pdf.headers.get("content-disposition")).toContain("attachment");
    expect(pdf.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.getPrivateMakeupMapPdf).toHaveBeenCalledWith(RUN_ID);
  });

  it("serves a Character Lock only from the exact private path on its ready record", async () => {
    const cookie = await ownerCookie();
    const response = await fetch(`${baseUrl}/api/character-locks/${LOCK_ID}/image`, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from("private-lock-image"));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.getPrivateCharacterLockImage).toHaveBeenCalledWith(`characters/${LOCK_ID}/face-lock.png`);

    mocks.getCharacterLock.mockResolvedValueOnce({
      id: LOCK_ID,
      status: "ready",
      imagePath: "characters/someone-elses-lock/face-lock.png",
    });
    const mismatch = await fetch(`${baseUrl}/api/character-locks/${LOCK_ID}/image`, { headers: { cookie } });
    expect(mismatch.status).toBe(404);
    expect(mocks.getPrivateCharacterLockImage).toHaveBeenCalledTimes(1);
  });
});
