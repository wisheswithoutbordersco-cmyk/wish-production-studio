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
      prefix === "products/quick-create/"
        ? [
            quickCreateMetadata,
            {
              name: "cover.png",
              created_at: "2026-12-13T12:03:00.000Z",
              updated_at: "2026-12-13T12:03:00.000Z",
            },
            {
              name: "draft.json",
              created_at: "2026-12-13T12:02:00.000Z",
              updated_at: "2026-12-13T12:02:00.000Z",
            },
            {
              name: "bad_meta_nothex.json",
              created_at: "2026-12-13T12:01:00.000Z",
              updated_at: "2026-12-13T12:01:00.000Z",
            },
          ]
        : pageFiles
    );
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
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
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(storageListMock).toHaveBeenNthCalledWith(
      1,
      "products/quick-create/",
      expect.objectContaining({ limit: 1000 })
    );
    expect(storageListMock.mock.calls[0]?.[1]).not.toHaveProperty("search");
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

  it("paginates unrelated metadata and page objects, preserving explicit tie ordering", async () => {
    const metadataFiles = Array.from({ length: 1001 }, (_, index) => ({
      name: `unrelated-${index}.txt`,
      created_at: "2026-12-13T12:00:00.000Z",
      updated_at: "2026-12-13T12:00:00.000Z",
    }));
    metadataFiles.push({
      name: "late_meta_abcdef12.json",
      created_at: "2026-12-13T12:00:00.000Z",
      updated_at: "2026-12-13T12:00:00.000Z",
    });
    const pageFiles = Array.from({ length: 1000 }, (_, index) => ({
      name: `asset-${index}.txt`,
      created_at: "2026-12-13T12:00:00.000Z",
      updated_at: "2026-12-13T12:00:00.000Z",
    }));
    pageFiles.push(
      {
        name: "page-002_abcdef12.png",
        created_at: "2026-12-13T12:00:00.000Z",
        updated_at: "2026-12-13T12:00:00.000Z",
      },
      {
        name: "page-010_abcdef12.png",
        created_at: "2026-12-13T12:00:00.000Z",
        updated_at: "2026-12-13T12:00:00.000Z",
      }
    );
    storageListMock.mockImplementation(async (prefix: string, options: { offset?: number }) => {
      const source = prefix === "products/quick-create/" ? metadataFiles : pageFiles;
      return source.slice(options.offset ?? 0, (options.offset ?? 0) + 1000);
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ jobId: "lateJob01", prompt: "Found late" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    const recent = await listRecentQuickCreateImages();

    expect(recent.map(image => image.pageNumber)).toEqual([10, 2]);
    expect(storageListMock.mock.calls.every(([, options]) =>
      options?.sortBy?.column === "name" && options.sortBy.order === "asc"
    )).toBe(true);
    expect(storageListMock.mock.calls.map(([prefix, options]) => [prefix, options?.offset])).toEqual([
      ["products/quick-create/", 0],
      ["products/quick-create/", 1000],
      ["pages/quick-create/lateJob01/", 0],
      ["pages/quick-create/lateJob01/", 1000],
    ]);
  });

  it("deduplicates overlapping object names across pages and keeps tied metadata ordered by name and grouped by job", async () => {
    const metadataFiles = [
      { ...quickCreateMetadata, name: "alpha_meta_abcdef12.json" },
      { ...quickCreateMetadata, name: "zeta_meta_abcdef12.json" },
    ];
    const pageFiles = [
      { name: "page-001_abcdef12.png", created_at: "2026-12-13T12:00:00.000Z", updated_at: "2026-12-13T12:00:00.000Z" },
      { name: "page-002_abcdef12.png", created_at: "2026-12-13T12:00:00.000Z", updated_at: "2026-12-13T12:00:00.000Z" },
    ];
    const firstPage = [
      ...pageFiles,
      ...Array.from({ length: 998 }, (_, index) => ({
        name: `asset-${index}.txt`,
        created_at: "2026-12-13T12:00:00.000Z",
        updated_at: "2026-12-13T12:00:00.000Z",
      })),
    ];
    storageListMock.mockImplementation(async (prefix: string, options: { offset?: number }) => {
      if (prefix === "products/quick-create/") return metadataFiles;
      return options.offset === 0 ? firstPage : [pageFiles[1], {
        name: "page-003_abcdef12.png",
        created_at: "2026-12-13T12:00:00.000Z",
        updated_at: "2026-12-13T12:00:00.000Z",
      }];
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      const jobId = String(input).includes("alpha_meta") ? "alphaJob01" : "zetaJob001";
      return new Response(JSON.stringify({ jobId, prompt: jobId }), { status: 200 });
    });

    const recent = await listRecentQuickCreateImages();

    expect(recent.map(image => image.id)).toEqual([
      "alphaJob01:3", "alphaJob01:2", "alphaJob01:1", "zetaJob001:3",
      "zetaJob001:2", "zetaJob001:1",
    ]);
    expect(storageListMock.mock.calls.map(([prefix, options]) => [prefix, options?.offset])).toEqual([
      ["products/quick-create/", 0],
      ["pages/quick-create/alphaJob01/", 0],
      ["pages/quick-create/alphaJob01/", 1000],
      ["pages/quick-create/zetaJob001/", 0],
      ["pages/quick-create/zetaJob001/", 1000],
    ]);
  });

  it("fails when a full page repeats object names even if timestamps differ", async () => {
    const fullPage = Array.from({ length: 1000 }, (_, index) => ({
      name: `object-${index}.txt`,
      created_at: "2026-12-13T12:00:00.000Z",
      updated_at: "2026-12-13T12:00:00.000Z",
    }));
    storageListMock.mockImplementation(async (_prefix: string, options: { offset?: number }) =>
      fullPage.map(file => ({ ...file, updated_at: options.offset ? "2026-12-13T12:01:00.000Z" : file.updated_at }))
    );

    await expect(listRecentQuickCreateImages()).rejects.toThrow("no object-name progress");
    expect(storageListMock).toHaveBeenCalledTimes(2);
  });

  it("errors explicitly at the documented 100-page safety ceiling", async () => {
    storageListMock.mockImplementation(async (_prefix: string, options: { offset?: number }) => {
      const offset = options.offset ?? 0;
      return Array.from({ length: 1000 }, (_, index) => ({
        name: `object-${offset + index}.txt`,
        created_at: "2026-12-13T12:00:00.000Z",
        updated_at: "2026-12-13T12:00:00.000Z",
      }));
    });

    await expect(listRecentQuickCreateImages()).rejects.toThrow("100-page safety limit");
    expect(storageListMock).toHaveBeenCalledTimes(100);
    expect(storageListMock).toHaveBeenLastCalledWith(
      "products/quick-create/",
      expect.objectContaining({ offset: 99000, limit: 1000 })
    );
  });

  it("stops when storage repeats a full page and propagates listing errors", async () => {
    const repeated = Array.from({ length: 1000 }, (_, index) => ({
      name: `unrelated-${index}.txt`,
      created_at: "2026-12-13T12:00:00.000Z",
      updated_at: "2026-12-13T12:00:00.000Z",
    }));
    storageListMock.mockImplementation(async (_prefix: string, options: { offset?: number }) =>
      (options.offset ?? 0) === 0 ? repeated : []
    );

    await expect(listRecentQuickCreateImages()).resolves.toEqual([]);
    expect(storageListMock).toHaveBeenCalledTimes(2);
    expect(storageListMock).toHaveBeenNthCalledWith(
      2,
      "products/quick-create/",
      expect.objectContaining({ offset: 1000 })
    );

    storageListMock.mockReset();
    storageListMock.mockResolvedValue(repeated);
    await expect(listRecentQuickCreateImages()).rejects.toThrow("repeated a page");
    expect(storageListMock).toHaveBeenCalledTimes(2);

    storageListMock.mockReset();
    storageListMock.mockRejectedValue(new Error("listing failed"));
    await expect(listRecentQuickCreateImages()).rejects.toThrow("listing failed");
  });
});
