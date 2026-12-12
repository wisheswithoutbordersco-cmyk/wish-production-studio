import { ENV } from "./_core/env";

export interface CharacterLockState {
  id: string;
  name: string;
  description: string;
  modelPrompt: string;
  imagePath: string | null;
  status: "pending" | "ready";
  createdAt: string;
  updatedAt: string;
}
export class CharacterLockStoreError extends Error {
  readonly statusCode = 503;
  constructor(message = "Character Lock storage is unavailable.") {
    super(message);
    this.name = "CharacterLockStoreError";
  }
}
interface CharacterLockRow { id: string; state: CharacterLockState; updated_at: string }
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
  if (!baseUrl || !key || !isServerOnlyKey(key)) {
    throw new CharacterLockStoreError("Character Lock requires the Studio's Supabase URL and a server-only SUPABASE_KEY.");
  }
  return { baseUrl, key };
}
function headers(prefer?: string): HeadersInit {
  const { key } = config();
  return { apikey: key, Authorization: `Bearer ${key}`, ...(prefer ? { Prefer: prefer } : {}) };
}
async function request<T>(url: string, init: RequestInit): Promise<T | undefined> {
  let response: Response;
  try { response = await fetch(url, init); }
  catch { throw new CharacterLockStoreError("Character Lock could not reach the Studio's Supabase database."); }
  if (!response.ok) throw new CharacterLockStoreError(`Character Lock could not access its private Supabase table (HTTP ${response.status}). Verify the migration and server-only key.`);
  if (response.status === 204) return undefined;
  const text = await response.text();
  if (!text) return undefined;
  try { return JSON.parse(text) as T; }
  catch { throw new CharacterLockStoreError("Character Lock received an invalid database response."); }
}
function tableUrl(params: URLSearchParams): string {
  const { baseUrl } = config();
  const url = new URL(`${baseUrl}/rest/v1/character_locks`);
  url.search = params.toString();
  return url.toString();
}
export async function insertCharacterLock(state: CharacterLockState): Promise<void> {
  const { baseUrl } = config();
  await request<unknown>(`${baseUrl}/rest/v1/character_locks`, {
    method: "POST",
    headers: { ...headers("return=minimal"), "Content-Type": "application/json" },
    body: JSON.stringify({ id: state.id, state, created_at: state.createdAt, updated_at: state.updatedAt }),
  });
}
export async function getCharacterLock(id: string): Promise<CharacterLockState | undefined> {
  const rows = await request<CharacterLockRow[]>(tableUrl(new URLSearchParams({ select: "id,state,updated_at", id: `eq.${id}`, limit: "1" })), { method: "GET", headers: headers() });
  return rows?.[0]?.state;
}
export async function listCharacterLocks(): Promise<CharacterLockState[]> {
  const params = new URLSearchParams({ select: "id,state,updated_at", order: "updated_at.desc", limit: "50" });
  const rows = await request<CharacterLockRow[]>(tableUrl(params), { method: "GET", headers: headers() });
  return (rows ?? []).map(row => row.state).filter(state => state?.status === "ready");
}
export async function updateCharacterLock(state: CharacterLockState): Promise<void> {
  const { baseUrl } = config();
  const url = new URL(`${baseUrl}/rest/v1/character_locks`);
  url.searchParams.set("id", `eq.${state.id}`);
  await request<CharacterLockRow[]>(url.toString(), {
    method: "PATCH",
    headers: { ...headers("return=representation"), "Content-Type": "application/json" },
    body: JSON.stringify({ state, updated_at: state.updatedAt }),
  });
}
