import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { storageGetMock, storageListMock } = vi.hoisted(() => ({
  storageGetMock: vi.fn(),
  storageListMock: vi.fn(),
}));

vi.mock("./storage", () => ({
  storageGet: storageGetMock,
  storageList: storageListMock,
}));

import { listRecentQuickCreateImages } from "./quickCreateHistory";

const quickCreateMetadata = {
  name: "ocean-book_meta_abcdef12.json",
  created_at: "2026-12-13T12:00:00.000Z",
  updated_at: "2026-12-13T12:00:00.000Z",
};

beforeEach(() => {
  storageGetMock.mockImplementation(async (key: string) => ({
    key,
    url: `https://storage.test/${key}`,
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  storageGetMock.mockReset();
  storageListMock.mockReset();
});

describe("stored Quick Create recent images", () => {
  it("loads image URLs from the persisted page objects, newest first, capped at ten", async () => {
    const pageFiles = Array.from({ length: 12 }, (_, index) => {
      const pageNumber = index + 1;
      return {
        name: `page-${String(pageNumber).padStart(3, "0")}_abcdef12.png`,
        created_at: `2026-12-13T12:${String(pageNumber).padStart(2, "0")}:00.000Z`,
        updated_at: `2026-12-13T12:${String(pageNumber).padStart(2, "0")}:00.000Z`,
      };
    });
    pageFiles.push({
      name: "export.pdf",
      created_at: "2026-12-13T12:13:00.000Z",
      updated_at: "2026-12-13T12:13:00.000Z",
    });
    storageListMock.mockImplementation(async (prefix: string) =>
      prefix === "products/quick-create/" ? [quickCreateMetadata] : pageFiles
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          jobId: "quick-job-123",
          prompt: "An ocean activity book cover and pages",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const recent = await listRecentQuickCreateImages(50);

    expect(recent).toHaveLength(10);
    expect(recent.map(image => image.pageNumber)).toEqual([
      12, 11, 10, 9, 8, 7, 6, 5, 4, 3,
    ]);
    expect(recent[0]).toEqual({
      id: "quick-job-123:12",
      imageUrl:
        "https://storage.test/pages/quick-create/quick-job-123/page-012_abcdef12.png",
      title: "An ocean activity book cover and pages",
      pageNumber: 12,
    });
    expect(storageListMock).toHaveBeenNthCalledWith(
      1,
      "products/quick-create/",
      expect.objectContaining({ search: "_meta_", limit: 1000 })
    );
    expect(storageListMock).toHaveBeenNthCalledWith(
      2,
      "pages/quick-create/quick-job-123/",
      expect.objectContaining({ limit: 1000 })
    );
  });

  it("skips malformed metadata and continues to valid stored generations", async () => {
    storageListMock.mockImplementation(async (prefix: string) => {
      if (prefix === "products/quick-create/") {
        return [
          {
            name: "bad_meta_11111111.json",
            created_at: "2026-12-13T12:02:00.000Z",
            updated_at: "2026-12-13T12:02:00.000Z",
          },
          {
            name: "good_meta_22222222.json",
            created_at: "2026-12-13T12:01:00.000Z",
            updated_at: "2026-12-13T12:01:00.000Z",
          },
        ];
      }
      return [
        {
          name: "page-001_abcdef12.png",
          created_at: "2026-12-13T12:00:00.000Z",
          updated_at: "2026-12-13T12:00:00.000Z",
        },
      ];
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      const url = String(input);
      const value = url.includes("bad_meta")
        ? { jobId: "../outside" }
        : { jobId: "validJob01", prompt: "Valid saved image" };
      return new Response(JSON.stringify(value), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const recent = await listRecentQuickCreateImages();

    expect(recent).toHaveLength(1);
    expect(recent[0].id).toBe("validJob01:1");
    expect(storageListMock).toHaveBeenCalledTimes(2);
    expect(storageListMock).toHaveBeenLastCalledWith(
      "pages/quick-create/validJob01/",
      expect.any(Object)
    );
  });
});
