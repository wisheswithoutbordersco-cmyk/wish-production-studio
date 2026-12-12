import { ENV } from "./_core/env";

const BUCKET = "makeup-map-private";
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
export async function ensurePrivateBucket(): Promise<void> {
  const { baseUrl, key } = getConfig();
  const headers = authHeaders(key);
  const lookup = await fetch(`${baseUrl}/storage/v1/bucket/${BUCKET}`, { headers });
  if (lookup.ok) {
    const bucket = (await lookup.json()) as { public?: boolean };
    if (bucket.public) throw new Error("The Makeup Map reference bucket must remain private.");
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
      file_size_limit: 20 * 1024 * 1024,
      allowed_mime_types: ["image/png", "image/jpeg", "image/webp"],
    }),
  });
  if (!create.ok && create.status !== 409) {
    throw new Error(`Makeup Map private storage could not create its bucket (HTTP ${create.status}).`);
  }
  if (create.status === 409) {
    const check = await fetch(`${baseUrl}/storage/v1/bucket/${BUCKET}`, { headers });
    if (!check.ok || ((await check.json()) as { public?: boolean }).public) {
      throw new Error("The Makeup Map reference bucket must remain private.");
    }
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
export async function putPrivateMakeupMapReference(
  runId: string,
  bytes: Buffer,
  mimeType: string
): Promise<string> {
  const { baseUrl, key } = getConfig();
  await ensureBucket();
  const ext = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
  const path = `${runId}/look-reference.${ext}`;
  const response = await fetch(objectUrl(baseUrl, path), {
    method: "POST",
    headers: { ...authHeaders(key), "Content-Type": mimeType, "x-upsert": "true" },
    body: new Uint8Array(bytes),
  });
  if (!response.ok) throw new Error(`Makeup Map could not save the private style reference (HTTP ${response.status}).`);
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
  const { baseUrl, key } = getConfig();
  await ensureBucket();
  const path = `characters/${characterLockId}/face-lock.png`;
  const response = await fetch(objectUrl(baseUrl, path), {
    method: "POST",
    headers: { ...authHeaders(key), "Content-Type": "image/png", "x-upsert": "true" },
    body: new Uint8Array(bytes),
  });
  if (!response.ok) throw new Error(`Character Lock could not save its private face anchor (HTTP ${response.status}).`);
  return path;
}
export async function getPrivateCharacterLockImage(path: string): Promise<Buffer> {
  if (!/^characters\/[a-zA-Z0-9_-]+\/face-lock\.png$/.test(path)) throw new Error("The Character Lock image path is invalid.");
  const { baseUrl, key } = getConfig();
  await ensureBucket();
  const response = await fetch(objectUrl(baseUrl, path), { headers: authHeaders(key) });
  if (!response.ok) throw new Error(`Character Lock could not read its private face anchor (HTTP ${response.status}).`);
  return Buffer.from(await response.arrayBuffer());
}
