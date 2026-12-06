export const BOOK_MODE_MAX_PAGES = 50;
export const BOOK_MODE_PRODUCT_TYPE = "coloring-book" as const;
export const BOOK_MODE_FULL_COLOR_PRODUCT_TYPE = "full-color-book" as const;
export const BOOK_MODE_PRODUCT_TYPES = [
  BOOK_MODE_PRODUCT_TYPE,
  BOOK_MODE_FULL_COLOR_PRODUCT_TYPE,
] as const;
export type BookModeProductType = (typeof BOOK_MODE_PRODUCT_TYPES)[number];
export const BOOK_MODE_DEFAULT_STYLE_LOCK =
  "black-and-white coloring page, bold clean lines, NO shading, NO text";
export const BOOK_MODE_FULL_COLOR_STYLE_LOCK =
  "full-color storybook illustration, cohesive vibrant palette, polished lighting and detail, NO text";
export function isBookModeProductType(
  value: unknown
): value is BookModeProductType {
  return (
    typeof value === "string" &&
    BOOK_MODE_PRODUCT_TYPES.includes(value as BookModeProductType)
  );
}
export function getBookModeStyleLock(productType: BookModeProductType): string {
  return productType === BOOK_MODE_FULL_COLOR_PRODUCT_TYPE
    ? BOOK_MODE_FULL_COLOR_STYLE_LOCK
    : BOOK_MODE_DEFAULT_STYLE_LOCK;
}
export const BOOK_MODE_MAX_PAGE_ATTEMPTS = 2;
export const BOOK_MODE_IMAGE_TIMEOUT_MS = 180_000;
export const BOOK_MODE_IMAGE_OUTPUT_PRICE_USD_PER_MILLION_TOKENS = 30;

export const BOOK_MODE_SIZE_PRESETS = [
  "8.5x11-portrait",
  "8.5x11-landscape",
  "11x14",
  "16x20",
  "square",
] as const;

export type BookModeSizePreset = (typeof BOOK_MODE_SIZE_PRESETS)[number];
export type BookModeRunStatus =
  | "ready"
  | "running"
  | "stopped"
  | "failed"
  | "complete";
export type BookModePageStatus =
  | "pending"
  | "generating"
  | "complete"
  | "failed";

/**
 * OpenAI calculator high-quality output-token estimates for the exact API sizes
 * returned by getImageGenerationSize in server/generators/quickCreate.ts.
 * Source: https://developers.openai.com/api/docs/guides/image-generation#calculating-costs
 */
export const BOOK_MODE_IMAGE_SIZE_ESTIMATES: Record<
  BookModeSizePreset,
  {
    apiRequestSize: `${number}x${number}`;
    firstAttemptOutputTokensPerPage: number;
    retryOutputTokensPerPage: number;
  }
> = {
  "8.5x11-portrait": {
    apiRequestSize: "1088x1408",
    firstAttemptOutputTokensPerPage: 1_569,
    retryOutputTokensPerPage: 6_273,
  },
  "8.5x11-landscape": {
    apiRequestSize: "1408x1088",
    firstAttemptOutputTokensPerPage: 1_569,
    retryOutputTokensPerPage: 6_273,
  },
  "11x14": {
    apiRequestSize: "1056x1344",
    firstAttemptOutputTokensPerPage: 1_560,
    retryOutputTokensPerPage: 6_155,
  },
  "16x20": {
    apiRequestSize: "1088x1360",
    firstAttemptOutputTokensPerPage: 1_587,
    retryOutputTokensPerPage: 6_431,
  },
  square: {
    apiRequestSize: "1024x1024",
    firstAttemptOutputTokensPerPage: 1_756,
    retryOutputTokensPerPage: 7_024,
  },
};

export interface BookModePageLine {
  title: string;
  scene: string;
}

export interface BookModePlan {
  productType: BookModeProductType;
  pageCount: number;
  characterLock: string;
  styleLock: string;
  pages: BookModePageLine[];
}

export interface BookModePageState extends BookModePageLine {
  pageNumber: number;
  attempts: number;
  status: BookModePageStatus;
  imageUrl?: string;
  error?: string;
}

export interface BookModeRunState {
  version: 1;
  id: string;
  productType: BookModeProductType;
  pageCount: number;
  sizePreset: BookModeSizePreset;
  plan: BookModePlan;
  status: BookModeRunStatus;
  pages: BookModePageState[];
  pdfUrl: string | null;
  filename: string;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BookModeCostEstimate {
  plannedPages: number;
  sizePreset: BookModeSizePreset;
  apiRequestSize: `${number}x${number}`;
  firstAttemptModel: "gpt-image-2.6-sunburst";
  retryModel: "gpt-image-2";
  firstAttemptOutputTokensPerPage: number;
  retryOutputTokensPerPage: number;
  estimatedImageCalls: number;
  maximumImageCallsIncludingOneRetryPerPage: number;
  estimatedImageOutputCostUsd: number;
  estimatedRetryReserveUsd: number;
  maximumImageOutputCostUsd: number;
}

export function estimateBookModeCost(
  pageCount: number,
  sizePreset: BookModeSizePreset
): BookModeCostEstimate {
  assertBookModePageCount(pageCount);
  const validatedSizePreset = validateBookModeSizePreset(sizePreset);
  const sizeEstimate = BOOK_MODE_IMAGE_SIZE_ESTIMATES[validatedSizePreset];
  const firstAttemptOutputTokens =
    pageCount * sizeEstimate.firstAttemptOutputTokensPerPage;
  const retryOutputTokens = pageCount * sizeEstimate.retryOutputTokensPerPage;
  const pricePerMillionTokens =
    BOOK_MODE_IMAGE_OUTPUT_PRICE_USD_PER_MILLION_TOKENS;

  return {
    plannedPages: pageCount,
    sizePreset: validatedSizePreset,
    apiRequestSize: sizeEstimate.apiRequestSize,
    firstAttemptModel: "gpt-image-2.6-sunburst",
    retryModel: "gpt-image-2",
    firstAttemptOutputTokensPerPage:
      sizeEstimate.firstAttemptOutputTokensPerPage,
    retryOutputTokensPerPage: sizeEstimate.retryOutputTokensPerPage,
    estimatedImageCalls: pageCount,
    maximumImageCallsIncludingOneRetryPerPage:
      pageCount * BOOK_MODE_MAX_PAGE_ATTEMPTS,
    estimatedImageOutputCostUsd:
      (firstAttemptOutputTokens * pricePerMillionTokens) / 1_000_000,
    estimatedRetryReserveUsd:
      (retryOutputTokens * pricePerMillionTokens) / 1_000_000,
    maximumImageOutputCostUsd:
      ((firstAttemptOutputTokens + retryOutputTokens) * pricePerMillionTokens) /
      1_000_000,
  };
}

export function assertBookModePageCount(
  value: unknown
): asserts value is number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > BOOK_MODE_MAX_PAGES
  ) {
    throw new Error(
      `Page count must be a whole number from 1 to ${BOOK_MODE_MAX_PAGES}.`
    );
  }
}

export function validateBookModeSizePreset(value: unknown): BookModeSizePreset {
  if (
    typeof value !== "string" ||
    !BOOK_MODE_SIZE_PRESETS.includes(value as BookModeSizePreset)
  ) {
    throw new Error("Choose a supported page size.");
  }
  return value as BookModeSizePreset;
}

export function validateBookModePlan(value: unknown): BookModePlan {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The Book Mode plan is missing or invalid.");
  }

  const plan = value as Partial<BookModePlan>;
  if (!isBookModeProductType(plan.productType)) {
    throw new Error("Choose a supported Book Mode product type.");
  }
  assertBookModePageCount(plan.pageCount);

  const characterLock = normalizePlanText(
    plan.characterLock,
    "Character lock",
    1_000
  );
  const submittedStyleLock = normalizePlanText(
    plan.styleLock,
    "Style lock",
    500
  );
  const styleLock = getBookModeStyleLock(plan.productType);
  if (submittedStyleLock !== styleLock) {
    throw new Error("The Book Mode style lock is fixed and cannot be changed.");
  }
  if (!Array.isArray(plan.pages) || plan.pages.length !== plan.pageCount) {
    throw new Error(
      `The plan must include exactly ${plan.pageCount} page lines.`
    );
  }

  const pages = plan.pages.map((page, index) => {
    if (!page || typeof page !== "object") {
      throw new Error(`Page ${index + 1} is invalid.`);
    }
    return {
      title: normalizePlanText(page.title, `Page ${index + 1} title`, 100),
      scene: normalizePlanText(page.scene, `Page ${index + 1} scene`, 500),
    };
  });

  return {
    productType: plan.productType,
    pageCount: plan.pageCount,
    characterLock,
    styleLock,
    pages,
  };
}

function normalizePlanText(
  value: unknown,
  label: string,
  maxLength: number
): string {
  if (typeof value !== "string") throw new Error(`${label} is required.`);
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) throw new Error(`${label} is required.`);
  if (normalized.length > maxLength) {
    throw new Error(`${label} must be ${maxLength} characters or fewer.`);
  }
  return normalized;
}

export function buildBookModePagePrompt(
  plan: BookModePlan,
  pageIndex: number
): string {
  if (
    !Number.isInteger(pageIndex) ||
    pageIndex < 0 ||
    pageIndex >= plan.pages.length
  ) {
    throw new Error("Page index is outside the approved plan.");
  }
  const page = plan.pages[pageIndex];
  if (plan.productType === BOOK_MODE_FULL_COLOR_PRODUCT_TYPE) {
    return `CHARACTER LOCK — repeat this description exactly for this page: ${plan.characterLock}\n\nSTYLE LOCK — apply this standing style exactly: ${plan.styleLock}\n\nPAGE ${pageIndex + 1} SCENE (this page only): ${page.title}. ${page.scene}\n\nThe page title and scene description are planning notes, not visible text. Render one complete, fully colored printable storybook illustration only. Use clear, rich colors and maintain the same palette, character identity, and visual treatment across the book. Do not make monochrome, grayscale, or coloring-page line art. Keep the locked character consistent in identity and distinctive features while changing the action and setting to match this page. Use the scene described above and do not reuse another page's scene.`;
  }
  return `CHARACTER LOCK — repeat this description exactly for this page: ${plan.characterLock}\n\nSTYLE LOCK — apply this standing style exactly: ${plan.styleLock}\n\nPAGE ${pageIndex + 1} SCENE (this page only): ${page.title}. ${page.scene}\n\nThe page title and scene description are planning notes, not visible text. Render one complete printable coloring-page illustration only. Keep the locked character consistent in identity and distinctive features, while changing the action and setting to match this page. Use the scene described above and do not reuse another page's scene.`;
}
