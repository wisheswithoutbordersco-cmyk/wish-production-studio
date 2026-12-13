import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("Nail Mode private storage", () => {
  let storage: typeof import("./nailModePrivateStorage");
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv("SUPABASE_URL", "https://unit-test.supabase.co");
    const claims = Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url");
    vi.stubEnv("SUPABASE_KEY", `header.${claims}.signature`);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    storage = await import("./nailModePrivateStorage");
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

  it("creates its dedicated private bucket when Supabase reports a missing bucket", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: "NoSuchBucket" }), { status: 400 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(storage.ensureNailModePrivateBucket()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://unit-test.supabase.co/storage/v1/bucket/nail-mode-private");
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://unit-test.supabase.co/storage/v1/bucket");
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({
      id: "nail-mode-private", name: "nail-mode-private", public: false,
      file_size_limit: 50 * 1024 * 1024,
      allowed_mime_types: expect.arrayContaining(["image/png", "application/pdf"]),
    });
  });

  it("refuses to write to a bucket that is already public", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ public: true }), { status: 200 }));
    await expect(storage.ensureNailModePrivateBucket()).rejects.toThrow("The Nail Mode asset bucket must remain private.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("writes source images, assembled page PNGs, and PDFs only to the dedicated private bucket", async () => {
    for (let index = 0; index < 3; index++) {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ public: false, allowed_mime_types: ["image/png", "image/jpeg", "image/webp", "application/pdf"], file_size_limit: 50 * 1024 * 1024 }), { status: 200 }));
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    }
    await storage.putPrivateNailModeSourceImage("run_123", 2, Buffer.from("source"));
    await storage.putPrivateNailModePagePng("run_123", 3, Buffer.from("page"));
    await storage.putPrivateNailModePdf("run_123", Buffer.from("pdf"));
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(fetchMock.mock.calls.filter(call => String(call[0]).includes("/object/")).map(call => call[0])).toEqual([
      "https://unit-test.supabase.co/storage/v1/object/nail-mode-private/products/nail-mode/run_123/source/task-02.png",
      "https://unit-test.supabase.co/storage/v1/object/nail-mode-private/products/nail-mode/run_123/pages/page-03.png",
      "https://unit-test.supabase.co/storage/v1/object/nail-mode-private/products/nail-mode/run_123/export.pdf",
    ]);
    expect(fetchMock.mock.calls.filter(call => String(call[0]).includes("/object/")).map(call => call[1]?.headers)).toEqual([
      expect.objectContaining({ "Content-Type": "image/png", "x-upsert": "true" }),
      expect.objectContaining({ "Content-Type": "image/png", "x-upsert": "true" }),
      expect.objectContaining({ "Content-Type": "application/pdf", "x-upsert": "true" }),
    ]);
    expect(fetchMock.mock.calls.filter(call => String(call[0]).includes("/object/")).every(call => String(call[0]).includes("/object/nail-mode-private/"))).toBe(true);
  });

  it("reads only versioned private sources and rejects path traversal before calling storage", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ public: false, allowed_mime_types: ["image/png", "image/jpeg", "image/webp", "application/pdf"], file_size_limit: 50 * 1024 * 1024 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(Buffer.from("private-v2"), { status: 200 }));
    await expect(storage.getPrivateNailModeSourceImage("run_123", 2, 2)).resolves.toEqual(Buffer.from("private-v2"));
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://unit-test.supabase.co/storage/v1/object/nail-mode-private/products/nail-mode/run_123/source/task-02-v2.png");
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({
      apikey: expect.stringContaining("header."),
      Authorization: expect.stringContaining("Bearer header."),
    });
    await expect(storage.getPrivateNailModePdf("../other-run")).rejects.toThrow("The Nail Mode run ID is invalid.");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
