// Supabase Storage helpers for independent Railway deployments.
// Files are uploaded to a public bucket and returned as public object URLs.

import { ENV } from "./_core/env";

const BUCKET_NAME = "production-studio";
let bucketReadyPromise: Promise<void> | undefined;

function getSupabaseConfig() {
  const supabaseUrl = ENV.supabaseUrl.replace(/\/+$/, "");
  const supabaseKey = ENV.supabaseKey;

  if (!supabaseUrl || !supabaseKey) {
    throw new Error(
      "Storage config missing: set SUPABASE_URL and SUPABASE_KEY",
    );
  }

  return { supabaseUrl, supabaseKey };
}

function normalizeKey(relKey: string): string {
  return relKey.replace(/^\/+/, "");
}

function appendHashSuffix(relKey: string): string {
  const hash = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const lastDot = relKey.lastIndexOf(".");
  if (lastDot === -1) return `${relKey}_${hash}`;
  return `${relKey.slice(0, lastDot)}_${hash}${relKey.slice(lastDot)}`;
}

function encodeObjectPath(key: string): string {
  return key
    .split("/")
    .filter(Boolean)
    .map(segment => encodeURIComponent(segment))
    .join("/");
}

function buildPublicUrl(supabaseUrl: string, key: string): string {
  return `${supabaseUrl}/storage/v1/object/public/${BUCKET_NAME}/${encodeObjectPath(key)}`;
}

async function ensurePublicBucket(): Promise<void> {
  const { supabaseUrl, supabaseKey } = getSupabaseConfig();
  const commonHeaders = {
    apikey: supabaseKey,
    Authorization: `Bearer ${supabaseKey}`,
  };

  const bucketResponse = await fetch(
    `${supabaseUrl}/storage/v1/bucket/${BUCKET_NAME}`,
    { headers: commonHeaders },
  );

  if (bucketResponse.ok) {
    const bucket = (await bucketResponse.json()) as { public?: boolean };
    if (bucket.public) return;

    const updateResponse = await fetch(
      `${supabaseUrl}/storage/v1/bucket/${BUCKET_NAME}`,
      {
        method: "PUT",
        headers: {
          ...commonHeaders,
          "content-type": "application/json",
        },
        body: JSON.stringify({ public: true }),
      },
    );

    if (!updateResponse.ok) {
      const detail = await updateResponse
        .text()
        .catch(() => updateResponse.statusText);
      throw new Error(
        `Supabase bucket update failed (${updateResponse.status}): ${detail}`,
      );
    }
    return;
  }

  if (bucketResponse.status !== 404) {
    const detail = await bucketResponse
      .text()
      .catch(() => bucketResponse.statusText);
    throw new Error(
      `Supabase bucket lookup failed (${bucketResponse.status}): ${detail}`,
    );
  }

  const createResponse = await fetch(`${supabaseUrl}/storage/v1/bucket`, {
    method: "POST",
    headers: {
      ...commonHeaders,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      id: BUCKET_NAME,
      name: BUCKET_NAME,
      public: true,
      file_size_limit: null,
      allowed_mime_types: null,
    }),
  });

  if (!createResponse.ok && createResponse.status !== 409) {
    const detail = await createResponse
      .text()
      .catch(() => createResponse.statusText);
    throw new Error(
      `Supabase bucket creation failed (${createResponse.status}): ${detail}`,
    );
  }
}

function ensureBucket(): Promise<void> {
  bucketReadyPromise ??= ensurePublicBucket().catch(error => {
    bucketReadyPromise = undefined;
    throw error;
  });
  return bucketReadyPromise;
}

export async function storagePut(
  relKey: string,
  data: Buffer | Uint8Array | string,
  contentType = "application/octet-stream",
): Promise<{ key: string; url: string }> {
  const { supabaseUrl, supabaseKey } = getSupabaseConfig();
  await ensureBucket();

  const key = appendHashSuffix(normalizeKey(relKey));
  const uploadUrl = `${supabaseUrl}/storage/v1/object/${BUCKET_NAME}/${encodeObjectPath(key)}`;
  const body =
    typeof data === "string" ? data : Buffer.from(data as Uint8Array);

  const uploadResponse = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      apikey: supabaseKey,
      Authorization: `Bearer ${supabaseKey}`,
      "Content-Type": contentType,
      "x-upsert": "false",
    },
    body,
  });

  if (!uploadResponse.ok) {
    const detail = await uploadResponse
      .text()
      .catch(() => uploadResponse.statusText);
    throw new Error(
      `Supabase storage upload failed (${uploadResponse.status}): ${detail}`,
    );
  }

  return { key, url: buildPublicUrl(supabaseUrl, key) };
}

export interface StorageObjectInfo {
  name: string;
  created_at: string | null;
  updated_at: string | null;
}

export interface StorageListOptions {
  limit?: number;
  offset?: number;
  search?: string;
  sortBy?: {
    column: "name" | "created_at" | "updated_at";
    order: "asc" | "desc";
  };
}

export async function storageList(
  prefix: string,
  options: StorageListOptions = {},
): Promise<StorageObjectInfo[]> {
  const { supabaseUrl, supabaseKey } = getSupabaseConfig();
  const limit = Math.max(1, Math.min(1000, Math.floor(options.limit ?? 100)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const response = await fetch(
    `${supabaseUrl}/storage/v1/object/list/${BUCKET_NAME}`,
    {
      method: "POST",
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prefix: normalizeKey(prefix),
        limit,
        offset,
        sortBy: options.sortBy ?? { column: "created_at", order: "desc" },
        ...(options.search ? { search: options.search } : {}),
      }),
    },
  );

  if (!response.ok) {
    const detail = await response.text().catch(() => response.statusText);
    throw new Error(
      `Supabase storage list failed (${response.status}): ${detail}`,
    );
  }

  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) {
    throw new Error("Supabase storage list returned an invalid response.");
  }

  return payload.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object" || !("name" in entry)) {
      return [];
    }
    const object = entry as Record<string, unknown>;
    if (typeof object.name !== "string") return [];
    return [
      {
        name: object.name,
        created_at:
          typeof object.created_at === "string" ? object.created_at : null,
        updated_at:
          typeof object.updated_at === "string" ? object.updated_at : null,
      },
    ];
  });
}

export async function storageGet(
  relKey: string,
): Promise<{ key: string; url: string }> {
  const { supabaseUrl } = getSupabaseConfig();
  const key = normalizeKey(relKey);
  return { key, url: buildPublicUrl(supabaseUrl, key) };
}

export async function storageGetSignedUrl(relKey: string): Promise<string> {
  const { url } = await storageGet(relKey);
  return url;
}
