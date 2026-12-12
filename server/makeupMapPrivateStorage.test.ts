import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("Makeup Map private bucket lookup", () => {
  let ensurePrivateBucket: () => Promise<void>;
  let storage: typeof import("./makeupMapPrivateStorage");
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv("SUPABASE_URL", "https://unit-test.supabase.co");
    const claims = Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url");
    vi.stubEnv("SUPABASE_KEY", `header.${claims}.signature`);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    storage = await import("./makeupMapPrivateStorage");
    ({ ensurePrivateBucket } = storage);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it.each([
    ["legacy statusCode body", { statusCode: "404", error: "Bucket not found", message: "Bucket not found" }],
    ["current NoSuchBucket code", { code: "NoSuchBucket", message: "The specified bucket does not exist." }],
  ])("creates a private bucket when lookup returns HTTP 400 with %s", async (_label, errorBody) => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify(errorBody), { status: 400 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    await expect(ensurePrivateBucket()).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://unit-test.supabase.co/storage/v1/bucket/makeup-map-private"
    );
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://unit-test.supabase.co/storage/v1/bucket");
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: "POST" });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({
      id: "makeup-map-private",
      public: false,
      file_size_limit: 50 * 1024 * 1024,
      allowed_mime_types: expect.arrayContaining(["image/png", "application/pdf"]),
    });
  });

  it("adds PDF exports to an existing restricted private bucket", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        public: false,
        file_size_limit: 20 * 1024 * 1024,
        allowed_mime_types: ["image/png", "image/jpeg", "image/webp"],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: "Successfully updated" }), { status: 200 }));

    await expect(ensurePrivateBucket()).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://unit-test.supabase.co/storage/v1/bucket/makeup-map-private");
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: "PUT" });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({
      public: false,
      file_size_limit: 50 * 1024 * 1024,
      allowed_mime_types: expect.arrayContaining(["image/png", "image/jpeg", "image/webp", "application/pdf"]),
    });
  });

  it("continues to create the bucket when the lookup returns HTTP 404", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    await expect(ensurePrivateBucket()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not create a bucket for an unrelated HTTP 400 response", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "InvalidRequest", message: "Malformed request" }), {
        status: 400,
      })
    );

    await expect(ensurePrivateBucket()).rejects.toThrow(
      "Makeup Map private storage lookup failed (HTTP 400)."
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("writes source images, page PNGs, and PDFs only to the private bucket", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ public: false, allowed_mime_types: null }), { status: 200 }))
      .mockResolvedValue(new Response(null, { status: 200 }));

    await storage.putPrivateMakeupMapSourceImage("run_123", 1, Buffer.from("source"));
    await storage.putPrivateMakeupMapPagePng("run_123", 2, Buffer.from("page"));
    await storage.putPrivateMakeupMapPdf("run_123", Buffer.from("pdf"));

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls.slice(1).map(call => call[0])).toEqual([
      "https://unit-test.supabase.co/storage/v1/object/makeup-map-private/products/makeup-map/run_123/source/generation-01.png",
      "https://unit-test.supabase.co/storage/v1/object/makeup-map-private/products/makeup-map/run_123/pages/page-02.png",
      "https://unit-test.supabase.co/storage/v1/object/makeup-map-private/products/makeup-map/run_123/export.pdf",
    ]);
    expect(fetchMock.mock.calls.slice(1).map(call => call[1]?.headers)).toEqual([
      expect.objectContaining({ "Content-Type": "image/png", "x-upsert": "true" }),
      expect.objectContaining({ "Content-Type": "image/png", "x-upsert": "true" }),
      expect.objectContaining({ "Content-Type": "application/pdf", "x-upsert": "true" }),
    ]);
  });

  it("reads private assets with server-only authorization and rejects unsafe run IDs", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ public: false, allowed_mime_types: null }), { status: 200 }))
      .mockResolvedValueOnce(new Response(Buffer.from("private-image"), { status: 200, headers: { "Content-Type": "image/png" } }));

    await expect(storage.getPrivateMakeupMapSourceImage("run_123", 3)).resolves.toEqual(Buffer.from("private-image"));
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "https://unit-test.supabase.co/storage/v1/object/makeup-map-private/products/makeup-map/run_123/source/generation-03.png"
    );
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({
      apikey: expect.stringContaining("header."),
      Authorization: expect.stringContaining("Bearer header."),
    });

    await expect(storage.getPrivateMakeupMapPdf("../other-run")).rejects.toThrow("The Makeup Map run ID is invalid.");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stages a replacement at a distinct private source version without overwriting version 1", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ public: false, allowed_mime_types: null }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(Buffer.from("private-replacement"), { status: 200, headers: { "Content-Type": "image/png" } }));

    await storage.putPrivateMakeupMapSourceImage("run_123", 3, Buffer.from("candidate"), 2);
    await expect(storage.getPrivateMakeupMapSourceImage("run_123", 3, 2)).resolves.toEqual(Buffer.from("private-replacement"));

    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "https://unit-test.supabase.co/storage/v1/object/makeup-map-private/products/makeup-map/run_123/source/generation-03-v2.png"
    );
    expect(fetchMock.mock.calls[2]?.[0]).toBe(fetchMock.mock.calls[1]?.[0]);
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({ "Content-Type": "image/png", "x-upsert": "true" });
    await expect(storage.getPrivateMakeupMapSourceImage("run_123", 3, 3)).rejects.toThrow("The Makeup Map source version is invalid.");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
