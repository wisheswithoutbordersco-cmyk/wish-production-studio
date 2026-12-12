import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("Makeup Map private bucket lookup", () => {
  let ensurePrivateBucket: () => Promise<void>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv("SUPABASE_URL", "https://unit-test.supabase.co");
    const claims = Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url");
    vi.stubEnv("SUPABASE_KEY", `header.${claims}.signature`);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    ({ ensurePrivateBucket } = await import("./makeupMapPrivateStorage"));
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
});
