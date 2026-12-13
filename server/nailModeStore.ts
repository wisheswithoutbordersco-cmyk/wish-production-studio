import type { NailModeRunState } from "@shared/nailMode";
import { ENV } from "./_core/env";

// Nail Mode plans, progress, usage, and private object references are server-only.
const TABLE = "nail_mode_runs";
const COLUMNS = "id,state,active_task,active_at,active_token,stop_requested,updated_at";
export interface NailModeRunRecord {
  state: NailModeRunState;
  activeTask: number | null;
  activeAt: Date | null;
  activeToken: string | null;
  stopRequested: boolean;
}
export interface NailModeRunPatch {
  state?: NailModeRunState;
  activeTask?: number | null;
  activeAt?: Date | null;
  activeToken?: string | null;
  stopRequested?: boolean;
}
export interface NailModeRunFilters {
  stopRequested?: boolean;
  activeToken?: string;
  leaseAvailableBefore?: Date;
}
interface SupabaseRow {
  id: string;
  state: NailModeRunState;
  active_task: number | null;
  active_at: string | null;
  active_token: string | null;
  stop_requested: boolean;
}
export class NailModeStoreError extends Error {
  readonly statusCode = 503;
  constructor(message = "Nail Mode persistence is unavailable.") {
    super(message);
    this.name = "NailModeStoreError";
  }
}
function isServerOnlyKey(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;
  const payload = key.split(".")[1];
  if (!payload) return false;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { role?: unknown };
    return claims.role === "service_role";
  } catch { return false; }
}
function config(): { baseUrl: string; key: string } {
  const baseUrl = ENV.supabaseUrl.replace(/\/+$/, "");
  const key = ENV.supabaseKey;
  if (!baseUrl || !key) throw new NailModeStoreError("Nail Mode needs the Studio's Supabase URL and server-only SUPABASE_KEY to save resumable progress.");
  if (!isServerOnlyKey(key)) throw new NailModeStoreError("Nail Mode requires a server-only service_role JWT or sb_secret_ key; anon and publishable keys are not allowed.");
  return { baseUrl, key };
}
function tableUrl(params: URLSearchParams): string {
  const { baseUrl } = config();
  const url = new URL(`${baseUrl}/rest/v1/${TABLE}`);
  url.search = params.toString();
  return url.toString();
}
function headers(prefer?: string): HeadersInit {
  const { key } = config();
  return { apikey: key, Authorization: `Bearer ${key}`, ...(prefer ? { Prefer: prefer } : {}) };
}
async function request<T>(url: string, init: RequestInit): Promise<T | undefined> {
  let response: Response;
  try { response = await fetch(url, init); }
  catch { throw new NailModeStoreError("Nail Mode could not reach the Studio's Supabase database."); }
  if (!response.ok) throw new NailModeStoreError(`Nail Mode could not access its private Supabase run table (HTTP ${response.status}). Verify the migration and server-only key.`);
  if (response.status === 204) return undefined;
  const text = await response.text();
  if (!text) return undefined;
  try { return JSON.parse(text) as T; }
  catch { throw new NailModeStoreError("Nail Mode received an invalid response from Supabase."); }
}
function toRecord(row: SupabaseRow): NailModeRunRecord {
  if (!row?.state) throw new NailModeStoreError("Nail Mode received an incomplete run record.");
  return {
    state: row.state,
    activeTask: row.active_task ?? null,
    activeAt: row.active_at ? new Date(row.active_at) : null,
    activeToken: row.active_token ?? null,
    stopRequested: row.stop_requested === true,
  };
}
export async function insertNailModeRunRecord(id: string, state: NailModeRunState): Promise<void> {
  const { baseUrl } = config();
  await request<unknown>(`${baseUrl}/rest/v1/${TABLE}`, {
    method: "POST",
    headers: { ...headers("return=minimal"), "Content-Type": "application/json" },
    body: JSON.stringify({ id, state, active_task: null, active_at: null, active_token: null, stop_requested: false, created_at: state.createdAt, updated_at: state.updatedAt }),
  });
}
export async function getNailModeRunRecord(id: string): Promise<NailModeRunRecord | undefined> {
  const params = new URLSearchParams({ select: COLUMNS, id: `eq.${id}`, limit: "1" });
  const rows = await request<SupabaseRow[]>(tableUrl(params), { method: "GET", headers: headers() });
  return rows?.[0] ? toRecord(rows[0]) : undefined;
}
export async function getLatestNailModeRunRecord(): Promise<NailModeRunRecord | undefined> {
  const params = new URLSearchParams({ select: COLUMNS, order: "updated_at.desc", limit: "1" });
  const rows = await request<SupabaseRow[]>(tableUrl(params), { method: "GET", headers: headers() });
  return rows?.[0] ? toRecord(rows[0]) : undefined;
}
function toPatch(patch: NailModeRunPatch): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (patch.state !== undefined) body.state = patch.state;
  if (patch.activeTask !== undefined) body.active_task = patch.activeTask;
  if (patch.activeAt !== undefined) body.active_at = patch.activeAt?.toISOString() ?? null;
  if (patch.activeToken !== undefined) body.active_token = patch.activeToken;
  if (patch.stopRequested !== undefined) body.stop_requested = patch.stopRequested;
  body.updated_at = patch.state?.updatedAt ?? new Date().toISOString();
  return body;
}
export async function updateNailModeRunRecord(id: string, patch: NailModeRunPatch, filters: NailModeRunFilters = {}): Promise<boolean> {
  const params = new URLSearchParams({ id: `eq.${id}` });
  if (filters.stopRequested !== undefined) params.set("stop_requested", `eq.${filters.stopRequested}`);
  if (filters.activeToken !== undefined) params.set("active_token", `eq.${filters.activeToken}`);
  if (filters.leaseAvailableBefore) params.set("or", `(active_task.is.null,active_at.lt.${filters.leaseAvailableBefore.toISOString()})`);
  const rows = await request<SupabaseRow[]>(tableUrl(params), {
    method: "PATCH",
    headers: { ...headers("return=representation"), "Content-Type": "application/json" },
    body: JSON.stringify(toPatch(patch)),
  });
  return Boolean(rows?.length);
}
