import { ENV } from "./_core/env";
import { MAKEUP_MAP_MAX_TASK_ATTEMPTS } from "@shared/makeupMap";

const BUCKET = "makeup-map-private";
const BUCKET_FILE_SIZE_LIMIT = 50 * 1024 * 1024;
const ALLOWED_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"] as const;
let bucketReady: Promise<void> | undefined;

function isServerOnlyKey(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;
  const payload = key.split(".")[1];
  if (!payload) return false;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { role?: unknown };
    return claims.role === "service_role";
  } catch { return false; }
}
function getConfig() {
  const baseUrl = ENV.supabaseUrl.replace(/\/+$/, "");
  const key = ENV.supabaseKey;
  if (!baseUrl || !key || !isServerOnlyKey(key)) throw new Error("Makeup Map private storage requires the Studio's server-only Supabase key.");
  return { baseUrl, key };
}
function authHeaders(key: string) {
  return { apikey: key, Authorization: `Bearer ${key}` };
}
// Storage's legacy envelope can report semantic 404 as HTTP 400.
export function isMissingBucketLookupError(status: number, body: unknown): boolean {
  if (status === 404) return true;
  if (status !== 400 || !body || typeof body !== "object") return false;
  const details = body as { code?: unknown; statusCode?: unknown };
  return details.code === "NoSuchBucket" || Number(details.statusCode) === 404;
}
async function ensurePdfAllowed(
  baseUrl: string,
  headers: ReturnType<typeof authHeaders>,
  bucket: { allowed_mime_types?: string[] | null; file_size_limit?: number | null }
): Promise<void> {
  const addPdf = Array.isArray(bucket.allowed_mime_types) && !bucket.allowed_mime_types.includes("application/pdf");
  const enlargeLimit = typeof bucket.file_size_limit === "number" && bucket.file_size_limit < BUCKET_FILE_SIZE_LIMIT;
  if (!addPdf && !enlargeLimit) return;
  const update = await fetch(`${baseUrl}/storage/v1/bucket/${BUCKET}`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      public: false,
      ...(addPdf ? { allowed_mime_types: Array.from(new Set([...bucket.allowed_mime_types!, ...ALLOWED_MIME_TYPES])) } : {}),
      ...(enlargeLimit ? { file_size_limit: BUCKET_FILE_SIZE_LIMIT } : {}),
    }),
  });
  if (!update.ok) throw new Error(`Makeup Map private storage could not allow PDF exports (HTTP ${update.status}).`);
}
export async function ensurePrivateBucket(): Promise<void> {
  const { baseUrl, key } = getConfig();
  const headers = authHeaders(key);
  const lookup = await fetch(`${baseUrl}/storage/v1/bucket/${BUCKET}`, { headers });
  if (lookup.ok) {
    const bucket = (await lookup.json()) as { public?: boolean; allowed_mime_types?: string[] | null; file_size_limit?: number | null };
    if (bucket.public) throw new Error("The Makeup Map reference bucket must remain private.");
    await ensurePdfAllowed(baseUrl, headers, bucket);
    return;
  }
  const lookupBody = await lookup.clone().json().catch(() => undefined);
  if (!isMissingBucketLookupError(lookup.status, lookupBody)) {
    throw new Error(`Makeup Map private storage lookup failed (HTTP ${lookup.status}).`);
  }
  const create = await fetch(`${baseUrl}/storage/v1/bucket`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      id: BUCKET,
      name: BUCKET,
      public: false,
      file_size_limit: BUCKET_FILE_SIZE_LIMIT,
      allowed_mime_types: ALLOWED_MIME_TYPES,
    }),
  });
  if (!create.ok && create.status !== 409) {
    throw new Error(`Makeup Map private storage could not create its bucket (HTTP ${create.status}).`);
  }
  if (create.status === 409) {
    const check = await fetch(`${baseUrl}/storage/v1/bucket/${BUCKET}`, { headers });
    if (!check.ok) {
      throw new Error("The Makeup Map reference bucket must remain private.");
    }
    const bucket = (await check.json()) as { public?: boolean; allowed_mime_types?: string[] | null; file_size_limit?: number | null };
    if (bucket.public) throw new Error("The Makeup Map reference bucket must remain private.");
    await ensurePdfAllowed(baseUrl, headers, bucket);
  }
}
function ensureBucket(): Promise<void> {
  bucketReady ??= ensurePrivateBucket().catch(error => {
    bucketReady = undefined;
    throw error;
  });
  return bucketReady;
}
function objectUrl(baseUrl: string, objectPath: string): string {
  const encoded = objectPath.split("/").map(segment => encodeURIComponent(segment)).join("/");
  return `${baseUrl}/storage/v1/object/${BUCKET}/${encoded}`;
}
function validRunId(runId: string): void {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(runId)) throw new Error("The Makeup Map run ID is invalid.");
}
function validTaskNumber(taskNumber: number): void {
  if (!Number.isInteger(taskNumber) || taskNumber < 1 || taskNumber > 99) throw new Error("The Makeup Map task number is invalid.");
}
function validPageNumber(pageNumber: number): void {
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 99) throw new Error("The Makeup Map page number is invalid.");
}
function sourceImagePath(runId: string, taskNumber: number, sourceVersion = 1): string {
  validRunId(runId);
  validTaskNumber(taskNumber);
  if (!Number.isInteger(sourceVersion) || sourceVersion < 1 || sourceVersion > MAKEUP_MAP_MAX_TASK_ATTEMPTS) {
    throw new Error("The Makeup Map source version is invalid.");
  }
  const versionSuffix = sourceVersion === 1 ? "" : `-v${sourceVersion}`;
  return `products/makeup-map/${runId}/source/generation-${String(taskNumber).padStart(2, "0")}${versionSuffix}.png`;
}
function pagePngPath(runId: string, pageNumber: number): string {
  validRunId(runId);
  validPageNumber(pageNumber);
  return `products/makeup-map/${runId}/pages/page-${String(pageNumber).padStart(2, "0")}.png`;
}
function pdfPath(runId: string): string {
  validRunId(runId);
  return `products/makeup-map/${runId}/export.pdf`;
}
async function putPrivateObject(path: string, bytes: Buffer, mimeType: string, failureLabel: string): Promise<void> {
  const { baseUrl, key } = getConfig();
  await ensureBucket();
  const response = await fetch(objectUrl(baseUrl, path), {
    method: "POST",
    headers: { ...authHeaders(key), "Content-Type": mimeType, "x-upsert": "true" },
    body: new Uint8Array(bytes),
  });
  if (!response.ok) throw new Error(`${failureLabel} (HTTP ${response.status}).`);
}
async function getPrivateObject(path: string, failureLabel: string): Promise<Buffer> {
  const { baseUrl, key } = getConfig();
  await ensureBucket();
  const response = await fetch(objectUrl(baseUrl, path), { headers: authHeaders(key) });
  if (!response.ok) throw new Error(`${failureLabel} (HTTP ${response.status}).`);
  return Buffer.from(await response.arrayBuffer());
}
export async function putPrivateMakeupMapReference(
  runId: string,
  bytes: Buffer,
  mimeType: string
): Promise<string> {
  validRunId(runId);
  const ext = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
  const path = `${runId}/look-reference.${ext}`;
  await putPrivateObject(path, bytes, mimeType, "Makeup Map could not save the private style reference");
  return path;
}
export async function getPrivateMakeupMapReference(path: string): Promise<{ bytes: Buffer; mimeType: string }> {
  if (!/^[a-zA-Z0-9_-]+\/look-reference\.(png|jpg|webp)$/.test(path)) {
    throw new Error("The saved Makeup Map reference path is invalid.");
  }
  const { baseUrl, key } = getConfig();
  await ensureBucket();
  const response = await fetch(objectUrl(baseUrl, path), { headers: authHeaders(key) });
  if (!response.ok) throw new Error(`Makeup Map could not read the private style reference (HTTP ${response.status}).`);
  return { bytes: Buffer.from(await response.arrayBuffer()), mimeType: response.headers.get("content-type") || "image/jpeg" };
}

export async function putPrivateCharacterLockImage(characterLockId: string, bytes: Buffer): Promise<string> {
  if (!/^[a-zA-Z0-9_-]+$/.test(characterLockId)) throw new Error("The Character Lock ID is invalid.");
  const path = `characters/${characterLockId}/face-lock.png`;
  await putPrivateObject(path, bytes, "image/png", "Character Lock could not save its private face anchor");
  return path;
}
export async function getPrivateCharacterLockImage(path: string): Promise<Buffer> {
  if (!/^characters\/[a-zA-Z0-9_-]+\/face-lock\.png$/.test(path)) throw new Error("The Character Lock image path is invalid.");
  return getPrivateObject(path, "Character Lock could not read its private face anchor");
}

export async function putPrivateMakeupMapSourceImage(
  runId: string,
  taskNumber: number,
  bytes: Buffer,
  sourceVersion = 1
): Promise<void> {
  await putPrivateObject(sourceImagePath(runId, taskNumber, sourceVersion), bytes, "image/png", "Makeup Map could not save the private source image");
}
export async function getPrivateMakeupMapSourceImage(
  runId: string,
  taskNumber: number,
  sourceVersion = 1
): Promise<Buffer> {
  return getPrivateObject(sourceImagePath(runId, taskNumber, sourceVersion), "Makeup Map could not read the private source image");
}
export async function putPrivateMakeupMapPagePng(runId: string, pageNumber: number, bytes: Buffer): Promise<void> {
  await putPrivateObject(pagePngPath(runId, pageNumber), bytes, "image/png", "Makeup Map could not save a private page PNG");
}
export async function getPrivateMakeupMapPagePng(runId: string, pageNumber: number): Promise<Buffer> {
  return getPrivateObject(pagePngPath(runId, pageNumber), "Makeup Map could not read the private page PNG");
}
export async function putPrivateMakeupMapPdf(runId: string, bytes: Buffer): Promise<void> {
  await putPrivateObject(pdfPath(runId), bytes, "application/pdf", "Makeup Map could not save the private PDF");
}
export async function getPrivateMakeupMapPdf(runId: string): Promise<Buffer> {
  return getPrivateObject(pdfPath(runId), "Makeup Map could not read the private PDF");
}
