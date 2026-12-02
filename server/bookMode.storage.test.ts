import { afterEach, describe, expect, it, vi } from "vitest";

const { mockEnv } = vi.hoisted(() => ({
  mockEnv: {
    supabaseUrl: "https://supabase.example.test",
    supabaseKey: "sb_secret_test_key",
  },
}));
vi.mock("./_core/env", () => ({ ENV: mockEnv }));

import type { BookModeRunState } from "@shared/bookMode";
import {
  BookModeStoreError,
  getBookModeRunRecord,
  getLatestBookModeRunRecord,
  insertBookModeRunRecord,
  updateBookModeRunRecord,
} from "./bookModeStore";

const state = {
  version: 1,
  id: "run-1",
  productType: "coloring-book",
  pageCount: 1,
  sizePreset: "8.5x11-portrait",
  plan: {
    productType: "coloring-book",
    pageCount: 1,
    characterLock: "A little fox.",
    styleLock:
      "black-and-white coloring page, bold clean lines, NO shading, NO text",
    pages: [{ title: "First Page", scene: "The fox sees a shell." }],
  },
  status: "ready",
  pages: [
    {
      pageNumber: 1,
      title: "First Page",
      scene: "The fox sees a shell.",
      attempts: 0,
      status: "pending",
    },
  ],
  pdfUrl: null,
  filename: "coloring-book-run-1.pdf",
  errorMessage: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
} as BookModeRunState;

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function runRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "run-1",
    state,
    active_page: 2,
    active_at: "2026-12-01T01:02:03.000Z",
    active_token: "lease-token",
    stop_requested: false,
    updated_at: "2026-12-01T01:02:03.000Z",
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  mockEnv.supabaseUrl = "https://supabase.example.test";
  mockEnv.supabaseKey = "sb_secret_test_key";
});

describe("Book Mode Supabase persistence", () => {
  it("inserts a JSONB run through the server-only PostgREST endpoint", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 201 }));

    await insertBookModeRunRecord("run-1", state);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0];
    expect(String(input)).toBe(
      "https://supabase.example.test/rest/v1/book_mode_runs"
    );
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("apikey")).toBe("sb_secret_test_key");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer sb_secret_test_key"
    );
    expect(new Headers(init?.headers).get("prefer")).toBe("return=minimal");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      id: "run-1",
      state,
      active_page: null,
      active_at: null,
      active_token: null,
      stop_requested: false,
    });
  });

  it("maps PostgreSQL columns to the runner record and fetches latest by update time", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse([runRow()]))
      .mockResolvedValueOnce(jsonResponse([runRow({ active_page: null })]));

    const record = await getBookModeRunRecord("run-1");
    const latest = await getLatestBookModeRunRecord();

    expect(record).toMatchObject({
      state,
      activePage: 2,
      activeAt: new Date("2026-12-01T01:02:03.000Z"),
      activeToken: "lease-token",
      stopRequested: false,
    });
    expect(latest?.activePage).toBeNull();
    expect(
      new URL(String(fetchMock.mock.calls[0][0])).searchParams.get("id")
    ).toBe("eq.run-1");
    expect(
      new URL(String(fetchMock.mock.calls[1][0])).searchParams.get("order")
    ).toBe("updated_at.desc");
  });

  it("uses atomic PostgREST filters for leases and conditional state updates", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse([runRow()]))
      .mockResolvedValueOnce(jsonResponse([]));

    const leaseUpdated = await updateBookModeRunRecord(
      "run-1",
      {
        activePage: 3,
        activeAt: new Date("2026-12-01T02:00:00.000Z"),
        activeToken: "new-token",
      },
      { leaseAvailableBefore: new Date("2026-12-01T01:55:00.000Z") }
    );
    const stateUpdated = await updateBookModeRunRecord(
      "run-1",
      { state, stopRequested: false },
      { stopRequested: false }
    );

    expect(leaseUpdated).toBe(true);
    expect(stateUpdated).toBe(false);
    const [leaseUrl, leaseInit] = fetchMock.mock.calls[0];
    const leaseParams = new URL(String(leaseUrl)).searchParams;
    expect(leaseParams.get("or")).toBe(
      "(active_page.is.null,active_at.lt.2026-12-01T01:55:00.000Z)"
    );
    expect(leaseInit?.method).toBe("PATCH");
    expect(JSON.parse(String(leaseInit?.body))).toMatchObject({
      active_page: 3,
      active_at: "2026-12-01T02:00:00.000Z",
      active_token: "new-token",
    });
    const [stateUrl, stateInit] = fetchMock.mock.calls[1];
    expect(new URL(String(stateUrl)).searchParams.get("stop_requested")).toBe(
      "eq.false"
    );
    expect(JSON.parse(String(stateInit?.body))).toMatchObject({
      state,
      stop_requested: false,
    });
  });

  it("rejects missing server configuration before making a request", async () => {
    mockEnv.supabaseKey = "";
    const fetchMock = vi.spyOn(globalThis, "fetch");

    await expect(
      insertBookModeRunRecord("run-1", state)
    ).rejects.toBeInstanceOf(BookModeStoreError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects public Supabase keys before making a request", async () => {
    mockEnv.supabaseKey = "sb_publishable_test_key";
    const fetchMock = vi.spyOn(globalThis, "fetch");

    await expect(getBookModeRunRecord("run-1")).rejects.toMatchObject({
      name: "BookModeStoreError",
      statusCode: 503,
      message: expect.stringContaining(
        "anon and publishable keys are not allowed"
      ),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts a legacy JWT only when its role claim is service_role", async () => {
    const header = Buffer.from(
      JSON.stringify({ alg: "HS256", typ: "JWT" })
    ).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({ role: "service_role" })
    ).toString("base64url");
    const testToken = `${header}.${payload}.fake-signature`;
    mockEnv.supabaseKey = testToken;
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse([]));

    await expect(getBookModeRunRecord("run-1")).resolves.toBeUndefined();
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("apikey")).toBe(
      testToken
    );
  });

  it("returns a sanitized persistence error without exposing provider response details", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("permission denied: hidden database detail", { status: 401 })
    );

    let caught: unknown;
    try {
      await getBookModeRunRecord("run-1");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BookModeStoreError);
    expect(caught).toMatchObject({
      statusCode: 503,
      message: expect.stringContaining("service-role/secret access"),
    });
    expect((caught as Error).message).not.toMatch(
      /hidden database detail|sb_secret_test_key/
    );
  });
});
