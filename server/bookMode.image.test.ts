import { afterEach, describe, expect, it, vi } from "vitest";
import { generateBookModeColoringPage } from "./generators/quickCreate";

describe("Book Mode image-call safety", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("makes one mocked provider request per persisted attempt and no hidden retries", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (typeof init?.body !== "string") {
        throw new Error("Expected one JSON image-generation request");
      }
      requests.push({
        url: String(input),
        body: JSON.parse(init.body) as Record<string, unknown>,
      });
      return new Response("provider unavailable", { status: 503 });
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      generateBookModeColoringPage(
        "approved page prompt",
        "8.5x11-portrait",
        1,
        10_000
      )
    ).rejects.toThrow(/image generation failed \(503\)/i);
    expect(requests).toHaveLength(1);

    await expect(
      generateBookModeColoringPage(
        "approved page prompt",
        "8.5x11-portrait",
        2,
        10_000
      )
    ).rejects.toThrow(/image generation failed \(503\)/i);
    expect(requests).toHaveLength(2);
    expect(requests.map(request => request.body.model)).toEqual([
      "gpt-image-2.6-sunburst",
      "gpt-image-2",
    ]);
    for (const request of requests) {
      expect(request.url).toBe("https://api.openai.com/v1/images/generations");
      expect(request.body).toEqual(
        expect.objectContaining({ n: 1, quality: "high", size: "1088x1408" })
      );
    }
  });
});
