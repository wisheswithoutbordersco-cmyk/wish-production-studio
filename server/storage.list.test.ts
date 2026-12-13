import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("storageList", () => {
  it("lists objects under a prefix with bounded options and parses storage metadata", async () => {
    vi.stubEnv("SUPABASE_URL", "https://unit-test.supabase.co");
    vi.stubEnv("SUPABASE_KEY", "unit-test-key");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            name: "page-001_abcd1234.png",
            created_at: "2026-12-13T12:00:00.000Z",
            updated_at: "2026-12-13T12:00:01.000Z",
            metadata: { size: 123 },
          },
          { name: "page-folder", id: null },
          { id: "missing-name" },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const { storageList } = await import("./storage");

    const objects = await storageList("/pages/quick-create/job-123/", {
      limit: 1500,
      offset: -10,
      search: "page-",
      sortBy: { column: "created_at", order: "desc" },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://unit-test.supabase.co/storage/v1/object/list/production-studio",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          apikey: "unit-test-key",
          Authorization: "Bearer unit-test-key",
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({
          prefix: "pages/quick-create/job-123/",
          limit: 1000,
          offset: 0,
          sortBy: { column: "created_at", order: "desc" },
          search: "page-",
        }),
      })
    );
    expect(objects).toEqual([
      {
        name: "page-001_abcd1234.png",
        created_at: "2026-12-13T12:00:00.000Z",
        updated_at: "2026-12-13T12:00:01.000Z",
      },
      { name: "page-folder", created_at: null, updated_at: null },
    ]);
  });

  it("surfaces storage listing failures with their HTTP status", async () => {
    vi.stubEnv("SUPABASE_URL", "https://unit-test.supabase.co");
    vi.stubEnv("SUPABASE_KEY", "unit-test-key");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("Forbidden", { status: 403, statusText: "Forbidden" })
    );
    const { storageList } = await import("./storage");

    await expect(storageList("pages/quick-create/job-123/")).rejects.toThrow(
      "Supabase storage list failed (403): Forbidden"
    );
  });
});
