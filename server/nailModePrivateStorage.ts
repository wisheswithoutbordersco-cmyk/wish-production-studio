import { ENV } from "./_core/env";
import { NAIL_MODE_MAX_TASK_ATTEMPTS } from "@shared/nailMode";

const BUCKET = "nail-mode-private";
const FILE_SIZE_LIMIT = 50 * 1024 * 1024;
const ALLOWED_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"] as const;
function isServerOnlyKey(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;
  const payload = key.split(".")[1];
  if (!payload) return false;
  try { return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).role === "service_role"; }
  catch { return false; }
}
function config() {
  const baseUrl = ENV.supabaseUrl.replace(/\/+$/, "");
  const key = ENV.supabaseKey;
  if (!baseUrl || !key || !isServerOnlyKey(key)) throw new Error("Nail Mode private storage requires the Studio's server-only Supabase key.");
  return { baseUrl, key };
}
function authHeaders(key: string) { return { apikey: key, Authorization: `Bearer ${key}` }; }
export function isMissingNailModeBucket(status: number, body: unknown): boolean {
  if (status === 404) return true;
  if (status !== 400 || !body || typeof body !== "object") return false;
  const details = body as { code?: unknown; statusCode?: unknown };
  return details.code === "NoSuchBucket" || Number(details.statusCode) === 404;
}
async function updateBucket(baseUrl: string, headers: ReturnType<typeof authHeaders>, bucket: { public?: boolean; allowed_mime_types?: string[] | null; file_size_limit?: number | null }): Promise<void> {
  if (bucket.public) throw new Error("The Nail Mode asset bucket must remain private.");
  const existingTypes = Array.isArray(bucket.allowed_mime_types) ? bucket.allowed_mime_types : [];
  const addTypes = !Array.isArray(bucket.allowed_mime_types) || ALLOWED_MIME_TYPES.some(type => !existingTypes.includes(type));
  const enlargeLimit = bucket.file_size_limit == null || bucket.file_size_limit < FILE_SIZE_LIMIT;
  if (!addTypes && !enlargeLimit) return;
  const allowed = Array.from(new Set([...existingTypes, ...ALLOWED_MIME_TYPES]));
  const response = await fetch(`${baseUrl}/storage/v1/bucket/${BUCKET}`, {
    method: "PUT", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ public: false, ...(addTypes ? { allowed_mime_types: allowed } : {}), ...(enlargeLimit ? { file_size_limit: FILE_SIZE_LIMIT } : {}) }),
  });
  if (!response.ok) throw new Error(`Nail Mode private storage could not configure its restricted bucket (HTTP ${response.status}).`);
}
export async function ensureNailModePrivateBucket(): Promise<void> {
  const { baseUrl, key } = config();
  const headers = authHeaders(key);
  const lookup = await fetch(`${baseUrl}/storage/v1/bucket/${BUCKET}`, { headers });
  if (lookup.ok) {
    const bucket = await lookup.json() as { public?: boolean; allowed_mime_types?: string[] | null; file_size_limit?: number | null };
    await updateBucket(baseUrl, headers, bucket);
    return;
  }
  const body = await lookup.clone().json().catch(() => undefined);
  if (!isMissingNailModeBucket(lookup.status, body)) throw new Error(`Nail Mode private bucket lookup failed (HTTP ${lookup.status}).`);
  const create = await fetch(`${baseUrl}/storage/v1/bucket`, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false, file_size_limit: FILE_SIZE_LIMIT, allowed_mime_types: ALLOWED_MIME_TYPES }),
  });
  if (create.ok) return;
  if (create.status !== 409) throw new Error(`Nail Mode private bucket could not be created (HTTP ${create.status}).`);
  const check = await fetch(`${baseUrl}/storage/v1/bucket/${BUCKET}`, { headers });
  if (!check.ok) throw new Error("The Nail Mode asset bucket must remain private.");
  await updateBucket(baseUrl, headers, await check.json() as { public?: boolean; allowed_mime_types?: string[] | null; file_size_limit?: number | null });
}
function ensureBucket(): Promise<void> {
  return ensureNailModePrivateBucket();
}
function validRunId(id: string): void {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error("The Nail Mode run ID is invalid.");
}
function objectUrl(baseUrl: string, path: string): string {
  return `${baseUrl}/storage/v1/object/${BUCKET}/${path.split("/").map(segment => encodeURIComponent(segment)).join("/")}`;
}
function sourcePath(id: string, taskNumber: number, sourceVersion = 1): string {
  validRunId(id);
  if (!Number.isInteger(taskNumber) || taskNumber < 1 || taskNumber > 99) throw new Error("The Nail Mode task number is invalid.");
  if (!Number.isInteger(sourceVersion) || sourceVersion < 1 || sourceVersion > NAIL_MODE_MAX_TASK_ATTEMPTS) throw new Error("The Nail Mode source version is invalid.");
  return `products/nail-mode/${id}/source/task-${String(taskNumber).padStart(2, "0")}${sourceVersion === 1 ? "" : `-v${sourceVersion}`}.png`;
}
function pagePath(id: string, pageNumber: number): string {
  validRunId(id);
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 99) throw new Error("The Nail Mode page number is invalid.");
  return `products/nail-mode/${id}/pages/page-${String(pageNumber).padStart(2, "0")}.png`;
}
function pdfPath(id: string): string { validRunId(id); return `products/nail-mode/${id}/export.pdf`; }
function revisionReferencePath(id: string, mimeType: "image/jpeg" | "image/png" | "image/webp"): string {
  validRunId(id);
  const extension = mimeType === "image/jpeg" ? "jpg" : mimeType === "image/png" ? "png" : "webp";
  return `products/nail-mode/${id}/reference/main-shape-rose.${extension}`;
}
async function put(path: string, bytes: Buffer, mimeType: string, label: string): Promise<void> {
  const { baseUrl, key } = config();
  await ensureBucket();
  const response = await fetch(objectUrl(baseUrl, path), { method: "POST", headers: { ...authHeaders(key), "Content-Type": mimeType, "x-upsert": "true" }, body: new Uint8Array(bytes) });
  if (!response.ok) throw new Error(`${label} could not be saved privately (HTTP ${response.status}).`);
}
async function get(path: string, label: string): Promise<Buffer> {
  const { baseUrl, key } = config();
  await ensureBucket();
  const response = await fetch(objectUrl(baseUrl, path), { headers: authHeaders(key) });
  if (!response.ok) throw new Error(`${label} could not be loaded from private storage (HTTP ${response.status}).`);
  return Buffer.from(await response.arrayBuffer());
}
export async function putPrivateNailModeSourceImage(id: string, taskNumber: number, bytes: Buffer, sourceVersion = 1): Promise<void> {
  await put(sourcePath(id, taskNumber, sourceVersion), bytes, "image/png", "Nail Mode source image");
}
export async function getPrivateNailModeSourceImage(id: string, taskNumber: number, sourceVersion = 1): Promise<Buffer> {
  return get(sourcePath(id, taskNumber, sourceVersion), "Nail Mode source image");
}
export async function putPrivateNailModeRevisionReference(id: string, bytes: Buffer, mimeType: "image/jpeg" | "image/png" | "image/webp"): Promise<void> {
  await put(revisionReferencePath(id, mimeType), bytes, mimeType, "Nail Mode revision reference");
}
export async function getPrivateNailModeRevisionReference(id: string, mimeType: "image/jpeg" | "image/png" | "image/webp"): Promise<Buffer> {
  return get(revisionReferencePath(id, mimeType), "Nail Mode revision reference");
}
export async function putPrivateNailModePagePng(id: string, pageNumber: number, bytes: Buffer): Promise<void> {
  await put(pagePath(id, pageNumber), bytes, "image/png", "Nail Mode page PNG");
}
export async function getPrivateNailModePagePng(id: string, pageNumber: number): Promise<Buffer> {
  return get(pagePath(id, pageNumber), "Nail Mode page PNG");
}
export async function putPrivateNailModePdf(id: string, bytes: Buffer): Promise<void> {
  await put(pdfPath(id), bytes, "application/pdf", "Nail Mode PDF");
}
export async function getPrivateNailModePdf(id: string): Promise<Buffer> {
  return get(pdfPath(id), "Nail Mode PDF");
}
