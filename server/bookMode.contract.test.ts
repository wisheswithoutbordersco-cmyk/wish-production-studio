import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockInvokeLLM, mockInsertBookModeRunRecord } = vi.hoisted(() => ({
  mockInvokeLLM: vi.fn(),
  mockInsertBookModeRunRecord: vi.fn(),
}));
vi.mock("./_core/llm", () => ({ invokeLLM: mockInvokeLLM }));
vi.mock("./bookModeStore", () => ({
  BookModeStoreError: class BookModeStoreError extends Error {},
  getBookModeRunRecord: vi.fn(),
  getLatestBookModeRunRecord: vi.fn(),
  insertBookModeRunRecord: mockInsertBookModeRunRecord,
  updateBookModeRunRecord: vi.fn(),
}));

import {
  BOOK_MODE_DEFAULT_STYLE_LOCK,
  BOOK_MODE_FULL_COLOR_PRODUCT_TYPE,
  BOOK_MODE_FULL_COLOR_STYLE_LOCK,
  assertBookModePageCount,
  buildBookModePagePrompt,
  estimateBookModeCost,
  validateBookModePlan,
} from "../shared/bookMode";
import { createBookModeRun, generateBookModePlan } from "./generators/bookMode";

const plan = {
  productType: "coloring-book" as const,
  pageCount: 2,
  characterLock: "A small orange fox with a white-tipped tail.",
  styleLock: BOOK_MODE_DEFAULT_STYLE_LOCK,
  pages: [
    {
      title: "Tidepool Visit",
      scene: "The fox studies shells beside a tidepool.",
    },
    {
      title: "Sailboat Ride",
      scene: "The fox rides in a little sailboat across calm water.",
    },
  ],
};
const fullColorPlan = {
  ...plan,
  productType: BOOK_MODE_FULL_COLOR_PRODUCT_TYPE,
  styleLock: BOOK_MODE_FULL_COLOR_STYLE_LOCK,
};

beforeEach(() => {
  vi.clearAllMocks();
});

const sizeCases = [
  ["8.5x11-portrait", "1088x1408", 1_569, 6_273],
  ["8.5x11-landscape", "1408x1088", 1_569, 6_273],
  ["11x14", "1056x1344", 1_560, 6_155],
  ["16x20", "1088x1360", 1_587, 6_431],
  ["square", "1024x1024", 1_756, 7_024],
] as const;

describe("Book Mode planning contracts", () => {
  it("allows up to 50 pages and rejects counts outside the supported range", () => {
    expect(() => assertBookModePageCount(1)).not.toThrow();
    expect(() => assertBookModePageCount(50)).not.toThrow();
    expect(() => assertBookModePageCount(0)).toThrow(
      /whole number from 1 to 50/
    );
    expect(() => assertBookModePageCount(51)).toThrow(
      /whole number from 1 to 50/
    );
  });

  it.each(sizeCases)(
    "estimates 10 pages from the selected %s API size and output-token counts",
    (sizePreset, apiRequestSize, firstTokens, retryTokens) => {
      const estimate = estimateBookModeCost(10, sizePreset);
      expect(estimate).toMatchObject({
        plannedPages: 10,
        sizePreset,
        apiRequestSize,
        firstAttemptModel: "gpt-image-2.6-sunburst",
        retryModel: "gpt-image-2",
        firstAttemptOutputTokensPerPage: firstTokens,
        retryOutputTokensPerPage: retryTokens,
        estimatedImageCalls: 10,
        maximumImageCallsIncludingOneRetryPerPage: 20,
      });
      expect(estimate.estimatedImageOutputCostUsd).toBeCloseTo(
        (10 * firstTokens * 30) / 1_000_000,
        10
      );
      expect(estimate.estimatedRetryReserveUsd).toBeCloseTo(
        (10 * retryTokens * 30) / 1_000_000,
        10
      );
      expect(estimate.maximumImageOutputCostUsd).toBeCloseTo(
        (10 * (firstTokens + retryTokens) * 30) / 1_000_000,
        10
      );
    }
  );

  it("passes the selected size into the planner estimate without a live model call", async () => {
    mockInvokeLLM.mockResolvedValueOnce({
      choices: [
        {
          message: {
            content: JSON.stringify({
              characterLock: "A friendly whale with a crescent-shaped tail.",
              styleLock: "untrusted model style text",
              pages: [
                {
                  title: "Moonlit Reef",
                  scene: "The whale swims past coral under the moon.",
                },
                {
                  title: "Bubble Trail",
                  scene: "The whale follows bubbles beside a kelp forest.",
                },
              ],
            }),
          },
        },
      ],
    } as never);

    const response = await generateBookModePlan({
      productType: "coloring-book",
      pageCount: 2,
      subject: "a friendly whale",
      theme: "ocean adventures",
      sizePreset: "16x20",
    });

    expect(response.estimate).toMatchObject({
      plannedPages: 2,
      sizePreset: "16x20",
      apiRequestSize: "1088x1360",
      firstAttemptOutputTokensPerPage: 1_587,
      retryOutputTokensPerPage: 6_431,
    });
    expect(response.plan.styleLock).toBe(BOOK_MODE_DEFAULT_STYLE_LOCK);
    expect(mockInvokeLLM).toHaveBeenCalledTimes(1);
  });

  it("builds a full-color plan with its separate server-owned style lock", async () => {
    mockInvokeLLM.mockResolvedValueOnce({
      choices: [
        {
          message: {
            content: JSON.stringify({
              characterLock: "A friendly whale with a crescent-shaped tail.",
              styleLock: "untrusted model style text",
              pages: [
                {
                  title: "Moonlit Reef",
                  scene: "The whale swims past coral under the moon.",
                },
                {
                  title: "Bubble Trail",
                  scene: "The whale follows bubbles beside a kelp forest.",
                },
              ],
            }),
          },
        },
      ],
    } as never);

    const response = await generateBookModePlan({
      productType: BOOK_MODE_FULL_COLOR_PRODUCT_TYPE,
      pageCount: 2,
      subject: "a friendly whale",
      theme: "ocean adventures",
      sizePreset: "16x20",
    });

    expect(response.plan).toMatchObject({
      productType: BOOK_MODE_FULL_COLOR_PRODUCT_TYPE,
      styleLock: BOOK_MODE_FULL_COLOR_STYLE_LOCK,
      pageCount: 2,
    });
    expect(response.estimate).toMatchObject({
      firstAttemptModel: "gpt-image-2.6-sunburst",
      retryModel: "gpt-image-2",
      maximumImageCallsIncludingOneRetryPerPage: 4,
    });
    const request = mockInvokeLLM.mock.calls[0][0];
    expect(request.messages[0].content).toContain(
      BOOK_MODE_FULL_COLOR_STYLE_LOCK
    );
    expect(request.messages[0].content).toContain("full-color book");
    expect(request.response_format.json_schema.name).toBe(
      "book_mode_full_color_plan"
    );
  });

  it("requires exactly one distinct plan line per page and normalizes text", () => {
    const normalized = validateBookModePlan({
      ...plan,
      characterLock: "  A small orange fox\n with a white-tipped tail.  ",
    });
    expect(normalized.characterLock).toBe(
      "A small orange fox with a white-tipped tail."
    );
    expect(() =>
      validateBookModePlan({ ...plan, pages: plan.pages.slice(0, 1) })
    ).toThrow(/exactly 2 page lines/);
  });

  it("keeps the full-color style lock fixed and preserves the mode in saved runs", async () => {
    const normalized = validateBookModePlan(fullColorPlan);
    expect(normalized.productType).toBe(BOOK_MODE_FULL_COLOR_PRODUCT_TYPE);
    expect(normalized.styleLock).toBe(BOOK_MODE_FULL_COLOR_STYLE_LOCK);
    expect(() =>
      validateBookModePlan({
        ...fullColorPlan,
        styleLock: BOOK_MODE_DEFAULT_STYLE_LOCK,
      })
    ).toThrow(/style lock is fixed and cannot be changed/);

    const prompt = buildBookModePagePrompt(normalized, 1);
    expect(prompt).toContain(BOOK_MODE_FULL_COLOR_STYLE_LOCK);
    expect(prompt).toContain("fully colored printable storybook illustration");
    expect(prompt).toContain(
      "Sailboat Ride. The fox rides in a little sailboat across calm water."
    );
    expect(prompt).not.toContain("Tidepool Visit");

    const run = await createBookModeRun({
      plan: normalized,
      sizePreset: "8.5x11-portrait",
    });
    expect(run.productType).toBe(BOOK_MODE_FULL_COLOR_PRODUCT_TYPE);
    expect(run.plan.styleLock).toBe(BOOK_MODE_FULL_COLOR_STYLE_LOCK);
    expect(run.filename).toMatch(/^full-color-book-/);
    expect(mockInsertBookModeRunRecord).toHaveBeenCalledWith(run.id, run);
  });

  it("rejects attempts to change the required style lock before database access", async () => {
    const invalidPlan = {
      ...plan,
      styleLock: "black-and-white coloring page, soft shading, NO text",
    };

    await expect(
      createBookModeRun({ plan: invalidPlan, sizePreset: "8.5x11-portrait" })
    ).rejects.toMatchObject({
      name: "BookModeError",
      statusCode: 400,
      message: /style lock is fixed and cannot be changed/,
    });
  });

  it("includes the same character and style locks with only the selected page scene", () => {
    const prompt = buildBookModePagePrompt(plan, 1);
    expect(prompt).toContain(plan.characterLock);
    expect(prompt).toContain(plan.styleLock);
    expect(prompt).toContain(
      "Sailboat Ride. The fox rides in a little sailboat across calm water."
    );
    expect(prompt).not.toContain("Tidepool Visit");
  });
});
