import type { BookModeRunState } from "@shared/bookMode";
import { ENV } from "./_core/env";

// Server-only module. Never import this store from client code or expose its key.
const BOOK_MODE_TABLE = "book_mode_runs";
const RUN_COLUMNS =
  "id,state,active_page,active_at,active_token,stop_requested,updated_at";

export interface BookModeRunRecord {
  state: BookModeRunState;
  activePage: number | null;
  activeAt: Date | null;
  activeToken: string | null;
  stopRequested: boolean;
}

export interface BookModeRunPatch {
  state?: BookModeRunState;
  activePage?: number | null;
  activeAt?: Date | null;
  activeToken?: string | null;
  stopRequested?: boolean;
}

export interface BookModeRunFilters {
  stopRequested?: boolean;
  activeToken?: string;
  leaseAvailableBefore?: Date;
}

interface SupabaseBookModeRow {
  id: string;
  state: BookModeRunState;
  active_page: number | null;
  active_at: string | null;
  active_token: string | null;
  stop_requested: boolean;
  updated_at: string;
}

export class BookModeStoreError extends Error {
  readonly statusCode = 503;

  constructor(message = "Book Mode persistence is unavailable.") {
    super(message);
    this.name = "BookModeStoreError";
  }
}

function isServerOnlySupabaseKey(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;
  const payload = key.split(".")[1];
  if (!payload) return false;
  try {
    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    ) as {
      role?: unknown;
    };
    return claims.role === "service_role";
  } catch {
    return false;
  }
}

function getSupabaseConfig(): { baseUrl: string; key: string } {
  const baseUrl = ENV.supabaseUrl.replace(/\/+$/, "");
  const key = ENV.supabaseKey;
  if (!baseUrl || !key) {
    throw new BookModeStoreError(
      "Book Mode needs the Studio's Supabase URL and a server-only SUPABASE_KEY to save resumable progress."
    );
  }
  if (!isServerOnlySupabaseKey(key)) {
    throw new BookModeStoreError(
      "Book Mode requires SUPABASE_KEY to be a server-only service_role JWT or sb_secret_ key; anon and publishable keys are not allowed."
    );
  }
  return { baseUrl, key };
}

function buildTableUrl(params: URLSearchParams): string {
  const { baseUrl } = getSupabaseConfig();
  const url = new URL(`${baseUrl}/rest/v1/${BOOK_MODE_TABLE}`);
  url.search = params.toString();
  return url.toString();
}

function getHeaders(prefer?: string): HeadersInit {
  const { key } = getSupabaseConfig();
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    ...(prefer ? { Prefer: prefer } : {}),
  };
}

async function parseResponse<T>(response: Response): Promise<T | undefined> {
  if (!response.ok) {
    // Do not return provider details to the owner-facing endpoint; they can
    // include database internals. The raw key is never included in diagnostics.
    throw new BookModeStoreError(
      `Book Mode could not access its Supabase run table (HTTP ${response.status}). Verify that the local migration is applied and SUPABASE_KEY has server-only service-role/secret access.`
    );
  }
  if (response.status === 204) return undefined;
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new BookModeStoreError(
      "Book Mode received an invalid response from Supabase."
    );
  }
}

async function request<T>(
  url: string,
  init: RequestInit
): Promise<T | undefined> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new BookModeStoreError(
      "Book Mode could not reach the Studio's Supabase database."
    );
  }
  return parseResponse<T>(response);
}

function toBookModeRecord(row: SupabaseBookModeRow): BookModeRunRecord {
  if (!row || typeof row !== "object" || !row.state) {
    throw new BookModeStoreError(
      "Book Mode received an incomplete run record from Supabase."
    );
  }
  return {
    state: row.state,
    activePage: row.active_page ?? null,
    activeAt: row.active_at ? new Date(row.active_at) : null,
    activeToken: row.active_token ?? null,
    stopRequested: row.stop_requested === true,
  };
}

export async function insertBookModeRunRecord(
  id: string,
  state: BookModeRunState
): Promise<void> {
  const { baseUrl } = getSupabaseConfig();
  const url = `${baseUrl}/rest/v1/${BOOK_MODE_TABLE}`;
  await request<unknown>(url, {
    method: "POST",
    headers: {
      ...getHeaders("return=minimal"),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      id,
      state,
      active_page: null,
      active_at: null,
      active_token: null,
      stop_requested: false,
      created_at: state.createdAt,
      updated_at: state.updatedAt,
    }),
  });
}

export async function getBookModeRunRecord(
  id: string
): Promise<BookModeRunRecord | undefined> {
  const params = new URLSearchParams({
    select: RUN_COLUMNS,
    id: `eq.${id}`,
    limit: "1",
  });
  const rows = await request<SupabaseBookModeRow[]>(buildTableUrl(params), {
    method: "GET",
    headers: getHeaders(),
  });
  return rows?.[0] ? toBookModeRecord(rows[0]) : undefined;
}

export async function getLatestBookModeRunRecord(): Promise<
  BookModeRunRecord | undefined
> {
  const params = new URLSearchParams({
    select: RUN_COLUMNS,
    order: "updated_at.desc",
    limit: "1",
  });
  const rows = await request<SupabaseBookModeRow[]>(buildTableUrl(params), {
    method: "GET",
    headers: getHeaders(),
  });
  return rows?.[0] ? toBookModeRecord(rows[0]) : undefined;
}

function toDatabasePatch(patch: BookModeRunPatch): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (patch.state !== undefined) body.state = patch.state;
  if (patch.activePage !== undefined) body.active_page = patch.activePage;
  if (patch.activeAt !== undefined) {
    body.active_at = patch.activeAt?.toISOString() ?? null;
  }
  if (patch.activeToken !== undefined) body.active_token = patch.activeToken;
  if (patch.stopRequested !== undefined) {
    body.stop_requested = patch.stopRequested;
  }
  body.updated_at = patch.state?.updatedAt ?? new Date().toISOString();
  return body;
}

export async function updateBookModeRunRecord(
  id: string,
  patch: BookModeRunPatch,
  filters: BookModeRunFilters = {}
): Promise<boolean> {
  const params = new URLSearchParams({ id: `eq.${id}` });
  if (filters.stopRequested !== undefined) {
    params.set("stop_requested", `eq.${filters.stopRequested}`);
  }
  if (filters.activeToken !== undefined) {
    params.set("active_token", `eq.${filters.activeToken}`);
  }
  if (filters.leaseAvailableBefore) {
    params.set(
      "or",
      `(active_page.is.null,active_at.lt.${filters.leaseAvailableBefore.toISOString()})`
    );
  }
  const rows = await request<SupabaseBookModeRow[]>(buildTableUrl(params), {
    method: "PATCH",
    headers: {
      ...getHeaders("return=representation"),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(toDatabasePatch(patch)),
  });
  return Boolean(rows?.length);
}
