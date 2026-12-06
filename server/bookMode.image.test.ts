import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import {
  generateBookModeColoringPage,
  generateBookModeFullColorPage,
} from "./generators/quickCreate";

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

  it("preserves color and uses the same model/request settings for full-color pages", async () => {
    const sourcePng = await sharp({
      create: {
        width: 32,
        height: 32,
        channels: 4,
        background: { r: 245, g: 35, b: 25, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (typeof init?.body !== "string") {
        throw new Error("Expected one JSON image-generation request");
      }
      requests.push({
        url: String(input),
        body: JSON.parse(init.body) as Record<string, unknown>,
      });
      return new Response(
        JSON.stringify({ data: [{ b64_json: sourcePng.toString("base64") }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const page = await generateBookModeFullColorPage(
      "approved full-color page prompt",
      "8.5x11-portrait",
      1,
      10_000
    );
    const centerPixel = await sharp(page)
      .extract({ left: 1_275, top: 1_650, width: 1, height: 1 })
      .toColourspace("srgb")
      .raw()
      .toBuffer();

    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(
      "https://api.openai.com/v1/images/generations"
    );
    expect(requests[0].body).toMatchObject({
      model: "gpt-image-2.6-sunburst",
      n: 1,
      quality: "high",
      size: "1088x1408",
    });
    expect(requests[0].body.prompt).toContain(
      "fully colored storybook illustration"
    );
    expect(centerPixel[0]).toBeGreaterThan(centerPixel[1]);
    expect(centerPixel[0]).toBeGreaterThan(centerPixel[2]);

    await generateBookModeFullColorPage(
      "approved full-color page prompt",
      "8.5x11-portrait",
      2,
      10_000
    );
    expect(requests).toHaveLength(2);
    expect(requests.map(request => request.body.model)).toEqual([
      "gpt-image-2.6-sunburst",
      "gpt-image-2",
    ]);
    for (const request of requests) {
      expect(request.body).toMatchObject({
        n: 1,
        quality: "high",
        size: "1088x1408",
      });
    }
  });

  it("keeps the existing coloring-book cleanup monochrome", async () => {
    const sourcePng = await sharp({
      create: {
        width: 32,
        height: 32,
        channels: 4,
        background: { r: 245, g: 35, b: 25, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ data: [{ b64_json: sourcePng.toString("base64") }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const page = await generateBookModeColoringPage(
      "approved coloring page prompt",
      "8.5x11-portrait",
      1,
      10_000
    );
    const centerPixel = await sharp(page)
      .extract({ left: 1_275, top: 1_650, width: 1, height: 1 })
      .toColourspace("srgb")
      .raw()
      .toBuffer();

    expect(centerPixel[0]).toBe(centerPixel[1]);
    expect(centerPixel[1]).toBe(centerPixel[2]);
  });
});
