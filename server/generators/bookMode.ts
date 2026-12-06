import { randomUUID } from "node:crypto";
import { nanoid } from "nanoid";
import {
  BOOK_MODE_FULL_COLOR_PRODUCT_TYPE,
  BOOK_MODE_IMAGE_TIMEOUT_MS,
  BOOK_MODE_MAX_PAGE_ATTEMPTS,
  BOOK_MODE_SIZE_PRESETS,
  assertBookModePageCount,
  buildBookModePagePrompt,
  estimateBookModeCost,
  getBookModeStyleLock,
  isBookModeProductType,
  validateBookModePlan,
  validateBookModeSizePreset,
  type BookModePlan,
  type BookModeProductType,
  type BookModeRunState,
  type BookModeSizePreset,
} from "@shared/bookMode";
import { ENV } from "../_core/env";
import { invokeLLM } from "../_core/llm";
import { assemblePdf } from "../pdfAssembly";
import { storagePut } from "../storage";
import {
  BookModeStoreError,
  getBookModeRunRecord,
  getLatestBookModeRunRecord,
  insertBookModeRunRecord,
  updateBookModeRunRecord,
  type BookModeRunRecord,
} from "../bookModeStore";
import {
  generateBookModeColoringPage,
  generateBookModeFullColorPage,
  getQuickCreatePageSizePoints,
  type SizePreset,
} from "./quickCreate";

const RUN_LEASE_TTL_MS = 5 * 60 * 1000;
const SIZE_PRESET_SET = new Set<string>(BOOK_MODE_SIZE_PRESETS);

type PlanRequest = {
  productType: BookModeProductType;
  pageCount: number;
  subject: string;
  theme: string;
  sizePreset: BookModeSizePreset;
};

type BookModeRecord = BookModeRunRecord;

export class BookModeError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly run?: BookModeRunState
  ) {
    super(message);
    this.name = "BookModeError";
  }
}

function requireText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string")
    throw new BookModeError(`${label} is required.`);
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) throw new BookModeError(`${label} is required.`);
  if (normalized.length > maxLength) {
    throw new BookModeError(
      `${label} must be ${maxLength} characters or fewer.`
    );
  }
  return normalized;
}

export function validateBookModePlanRequest(value: unknown): PlanRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BookModeError("Book details are missing.");
  }
  const input = value as Record<string, unknown>;
  if (!isBookModeProductType(input.productType)) {
    throw new BookModeError("Choose a supported Book Mode product type.");
  }
  let sizePreset: BookModeSizePreset;
  try {
    sizePreset = validateBookModeSizePreset(
      input.sizePreset ?? "8.5x11-portrait"
    );
  } catch (error) {
    throw new BookModeError(
      error instanceof Error ? error.message : "Choose a supported page size."
    );
  }
  try {
    assertBookModePageCount(input.pageCount);
  } catch (error) {
    throw new BookModeError(
      error instanceof Error ? error.message : "Page count is invalid."
    );
  }
  return {
    productType: input.productType,
    pageCount: input.pageCount,
    subject: requireText(input.subject, "Main character or subject", 300),
    theme: requireText(input.theme, "Theme", 200),
    sizePreset,
  };
}

function extractLlmText(result: Awaited<ReturnType<typeof invokeLLM>>): string {
  const content = result.choices[0]?.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(part =>
      part.type === "text" && typeof part.text === "string" ? part.text : ""
    )
    .join("")
    .trim();
}

function assertDistinctPageScenes(plan: BookModePlan): void {
  const normalizedScenes = plan.pages.map(page =>
    `${page.title} ${page.scene}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
  );
  if (new Set(normalizedScenes).size !== normalizedScenes.length) {
    throw new BookModeError(
      "The plan repeated a page scene. Regenerate the plan before approving it.",
      502
    );
  }
}

export async function generateBookModePlan(inputValue: unknown): Promise<{
  plan: BookModePlan;
  estimate: ReturnType<typeof estimateBookModeCost>;
}> {
  const input = validateBookModePlanRequest(inputValue);
  const isFullColor = input.productType === BOOK_MODE_FULL_COLOR_PRODUCT_TYPE;
  const styleLock = getBookModeStyleLock(input.productType);
  const schema = {
    type: "object",
    properties: {
      characterLock: { type: "string" },
      styleLock: { type: "string" },
      pages: {
        type: "array",
        items: {
          type: "object",
          properties: {
            title: { type: "string" },
            scene: { type: "string" },
          },
          required: ["title", "scene"],
          additionalProperties: false,
        },
      },
    },
    required: ["characterLock", "styleLock", "pages"],
    additionalProperties: false,
  };

  let result: Awaited<ReturnType<typeof invokeLLM>>;
  try {
    result = await invokeLLM({
      maxTokens: 7_000,
      messages: [
        {
          role: "system",
          content: isFullColor
            ? `You are a full-color storybook art director. Return a concise JSON plan for a ${input.pageCount}-page full-color book. Create one exact CHARACTER LOCK describing the named subject's stable identity and distinctive features; repeat that same lock unchanged as the basis for every page. The STYLE LOCK must be exactly: "${styleLock}". Return exactly ${input.pageCount} page objects. Each needs a short title and a distinct, drawable scene description of one or two sentences. Every page should show the same locked subject doing something different in a scene relevant to the theme. Plan fully colored, printable storybook illustrations with a coherent palette across pages. Do not repeat scenes, add a cover, or include page text in the artwork. Keep scenes suitable for a general audience.`
            : `You are a coloring-book art director. Return a concise JSON plan for a ${input.pageCount}-page coloring book. Create one exact CHARACTER LOCK describing the named subject's stable identity and distinctive features; repeat that same lock unchanged as the basis for every page. The STYLE LOCK must be exactly: "${styleLock}". Return exactly ${input.pageCount} page objects. Each needs a short title and a distinct, drawable scene description of one or two sentences. Every page should show the same locked subject doing something different in a scene relevant to the theme. Do not repeat scenes, add a cover, or include page text in the artwork. Keep scenes printable and suitable for a general-audience coloring book.`,
        },
        {
          role: "user",
          content: `PRODUCT TYPE: ${isFullColor ? "full-color book" : "coloring book"}\nPAGE COUNT: ${input.pageCount}\nMAIN CHARACTER OR SUBJECT: ${input.subject}\nTHEME: ${input.theme}\n\nCreate the character lock and a different title/scene for every page.`,
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: isFullColor
            ? "book_mode_full_color_plan"
            : "book_mode_coloring_plan",
          strict: true,
          schema,
        },
      },
    });
  } catch (error) {
    throw new BookModeError(
      error instanceof Error
        ? `Plan generation failed: ${error.message}`
        : "Plan generation failed.",
      502
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(extractLlmText(result));
  } catch {
    throw new BookModeError(
      "The text model returned an unreadable plan. Please try again.",
      502
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BookModeError("The text model returned an invalid plan.", 502);
  }
  const generated = parsed as Record<string, unknown>;
  const plan = validateBookModePlan({
    productType: input.productType,
    pageCount: input.pageCount,
    characterLock: generated.characterLock,
    // The selected product's required style lock is server-owned.
    styleLock,
    pages: generated.pages,
  });
  assertDistinctPageScenes(plan);
  return {
    plan,
    estimate: estimateBookModeCost(plan.pageCount, input.sizePreset),
  };
}

async function findBookModeRecord(
  runId: string
): Promise<BookModeRecord | undefined> {
  return getBookModeRunRecord(runId);
}

async function saveRunState(
  state: BookModeRunState,
  expectedStopRequested: boolean
): Promise<boolean> {
  await updateBookModeRunRecord(
    state.id,
    { state },
    { stopRequested: expectedStopRequested }
  );
  const current = await findBookModeRecord(state.id);
  return Boolean(current && current.stopRequested === expectedStopRequested);
}

export async function createBookModeRun(input: {
  plan: unknown;
  sizePreset: unknown;
}): Promise<BookModeRunState> {
  let plan: BookModePlan;
  try {
    plan = validateBookModePlan(input.plan);
  } catch (error) {
    throw new BookModeError(
      error instanceof Error ? error.message : "The Book Mode plan is invalid."
    );
  }
  assertDistinctPageScenes(plan);
  const sizePreset = validateBookModeSizePreset(input.sizePreset);
  if (!SIZE_PRESET_SET.has(sizePreset)) {
    throw new BookModeError("Choose a supported page size.");
  }
  const id = nanoid(18);
  const now = new Date().toISOString();
  const state: BookModeRunState = {
    version: 1,
    id,
    productType: plan.productType,
    pageCount: plan.pageCount,
    sizePreset,
    plan,
    status: "ready",
    pages: plan.pages.map((page, index) => ({
      ...page,
      pageNumber: index + 1,
      attempts: 0,
      status: "pending",
    })),
    pdfUrl: null,
    filename: `${plan.productType === BOOK_MODE_FULL_COLOR_PRODUCT_TYPE ? "full-color-book" : "coloring-book"}-${id}.pdf`,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
  };
  await insertBookModeRunRecord(id, state);
  return state;
}

export async function getBookModeRun(runId: string): Promise<BookModeRunState> {
  const record = await findBookModeRecord(runId);
  if (!record) throw new BookModeError("Book Mode run not found.", 404);
  return record.state;
}

export async function getLatestBookModeRun(): Promise<BookModeRunState | null> {
  const record = await getLatestBookModeRunRecord();
  return record?.state ?? null;
}

export async function stopBookModeRun(
  runId: string
): Promise<BookModeRunState> {
  const record = await findBookModeRecord(runId);
  if (!record) throw new BookModeError("Book Mode run not found.", 404);
  if (record.state.status === "complete" || record.state.status === "failed") {
    return record.state;
  }
  const state = {
    ...record.state,
    status: "stopped" as const,
    updatedAt: new Date().toISOString(),
  };
  await updateBookModeRunRecord(runId, { state, stopRequested: true });
  return state;
}

export async function resumeBookModeRun(
  runId: string
): Promise<BookModeRunState> {
  const record = await findBookModeRecord(runId);
  if (!record) throw new BookModeError("Book Mode run not found.", 404);
  if (record.state.status === "failed") {
    throw new BookModeError(
      record.state.errorMessage ?? "This run failed and cannot be resumed.",
      409,
      record.state
    );
  }
  if (record.state.status === "complete") return record.state;
  const hasFreshLease =
    record.activePage !== null &&
    record.activeAt !== null &&
    Date.now() - new Date(record.activeAt).getTime() < RUN_LEASE_TTL_MS;
  if (hasFreshLease) {
    throw new BookModeError(
      "A page is still finishing. Wait for it to settle before resuming.",
      409,
      record.state
    );
  }
  if (record.state.pages.some(page => page.status === "failed")) {
    throw new BookModeError(
      record.state.errorMessage ?? "A page failed after its one retry.",
      409,
      record.state
    );
  }
  const interruptedPage = record.state.pages.find(
    page => page.status === "generating"
  );
  let recoveredState = record.state;
  if (interruptedPage) {
    const exhausted = interruptedPage.attempts >= BOOK_MODE_MAX_PAGE_ATTEMPTS;
    const interruptionMessage = exhausted
      ? `Page ${interruptedPage.pageNumber} was interrupted on its final permitted attempt. No further image requests will be made.`
      : `Page ${interruptedPage.pageNumber} was interrupted before completion. One retry remains.`;
    recoveredState = {
      ...record.state,
      status: exhausted ? "failed" : "running",
      errorMessage: exhausted ? interruptionMessage : null,
      pages: record.state.pages.map(page =>
        page.pageNumber === interruptedPage.pageNumber
          ? {
              ...page,
              status: exhausted ? "failed" : "pending",
              error: interruptionMessage,
            }
          : page
      ),
      updatedAt: new Date().toISOString(),
    };
  }
  const state: BookModeRunState =
    recoveredState.status === "failed"
      ? recoveredState
      : {
          ...recoveredState,
          status: "running",
          errorMessage: null,
          updatedAt: new Date().toISOString(),
        };
  await updateBookModeRunRecord(runId, {
    state,
    stopRequested: false,
    ...(record.activePage !== null || interruptedPage
      ? { activePage: null, activeAt: null, activeToken: null }
      : {}),
  });
  return state;
}

async function acquirePageLease(
  runId: string,
  pageNumber: number
): Promise<string> {
  const token = randomUUID();
  const staleBefore = new Date(Date.now() - RUN_LEASE_TTL_MS);
  await updateBookModeRunRecord(
    runId,
    { activePage: pageNumber, activeAt: new Date(), activeToken: token },
    { leaseAvailableBefore: staleBefore }
  );
  const record = await findBookModeRecord(runId);
  if (!record) throw new BookModeError("Book Mode run not found.", 404);
  if (record.activeToken !== token) {
    throw new BookModeError(
      "Another page request is active. Wait before continuing.",
      409,
      record.state
    );
  }
  return token;
}

async function releasePageLease(runId: string, token: string): Promise<void> {
  await updateBookModeRunRecord(
    runId,
    { activePage: null, activeAt: null, activeToken: null },
    { activeToken: token }
  );
}

function pageAt(state: BookModeRunState, pageNumber: number) {
  if (
    !Number.isInteger(pageNumber) ||
    pageNumber < 1 ||
    pageNumber > state.pageCount
  ) {
    throw new BookModeError("Page number is outside the approved plan.");
  }
  return state.pages[pageNumber - 1];
}

export async function generateBookModePageAttempt(
  runId: string,
  pageNumber: number
): Promise<BookModeRunState> {
  const token = await acquirePageLease(runId, pageNumber);
  try {
    let record = await findBookModeRecord(runId);
    if (!record) throw new BookModeError("Book Mode run not found.", 404);
    let state = record.state;
    const page = pageAt(state, pageNumber);

    if (record.stopRequested || state.status === "stopped") {
      throw new BookModeError(
        "The run is stopped. Resume it before generating another page.",
        409,
        state
      );
    }
    if (
      state.status === "failed" ||
      page.status === "failed" ||
      page.attempts >= BOOK_MODE_MAX_PAGE_ATTEMPTS
    ) {
      if (page.status !== "failed") {
        state = {
          ...state,
          status: "failed",
          errorMessage: `Page ${pageNumber} has used its one retry. No further pages were generated.`,
          pages: state.pages.map(item =>
            item.pageNumber === pageNumber
              ? { ...item, status: "failed" }
              : item
          ),
          updatedAt: new Date().toISOString(),
        };
        await saveRunState(state, record.stopRequested);
      }
      throw new BookModeError(
        state.errorMessage ?? `Page ${pageNumber} failed.`,
        409,
        state
      );
    }
    if (page.status === "complete") return state;
    const nextIncompletePage = state.pages.find(
      item => item.status !== "complete"
    );
    if (nextIncompletePage && nextIncompletePage.pageNumber !== pageNumber) {
      throw new BookModeError(
        `Page ${nextIncompletePage.pageNumber} is next in the saved checklist.`,
        409,
        state
      );
    }
    if (state.status === "complete") {
      throw new BookModeError("The run is already complete.", 409, state);
    }

    const attemptNumber = page.attempts + 1;
    state = {
      ...state,
      status: "running",
      errorMessage: null,
      pages: state.pages.map(item =>
        item.pageNumber === pageNumber
          ? {
              ...item,
              attempts: attemptNumber,
              status: "generating",
              error: undefined,
            }
          : item
      ),
      updatedAt: new Date().toISOString(),
    };
    const started = await saveRunState(state, false);
    record = await findBookModeRecord(runId);
    if (!started || !record || record.stopRequested) {
      throw new BookModeError(
        "The run was stopped before this page started.",
        409,
        record?.state ?? state
      );
    }

    try {
      const prompt = buildBookModePagePrompt(state.plan, pageNumber - 1);
      const generatePage =
        state.productType === BOOK_MODE_FULL_COLOR_PRODUCT_TYPE
          ? generateBookModeFullColorPage
          : generateBookModeColoringPage;
      const imageBuffer = await generatePage(
        prompt,
        state.sizePreset as SizePreset,
        attemptNumber,
        BOOK_MODE_IMAGE_TIMEOUT_MS
      );
      const { url: imageUrl } = await storagePut(
        `products/book-mode/${runId}/page-${String(pageNumber).padStart(3, "0")}.png`,
        imageBuffer,
        "image/png"
      );
      record = await findBookModeRecord(runId);
      if (!record) throw new BookModeError("Book Mode run not found.", 404);
      const current = record.state;
      const completed: BookModeRunState = {
        ...current,
        status: record.stopRequested ? "stopped" : "running",
        errorMessage: null,
        pages: current.pages.map(item =>
          item.pageNumber === pageNumber
            ? { ...item, status: "complete", imageUrl, error: undefined }
            : item
        ),
        updatedAt: new Date().toISOString(),
      };
      await saveRunState(completed, record.stopRequested);
      return await getBookModeRun(runId);
    } catch (error) {
      if (error instanceof BookModeError && error.run) throw error;
      if (error instanceof BookModeStoreError) throw error;
      record = await findBookModeRecord(runId);
      if (!record) throw new BookModeError("Book Mode run not found.", 404);
      const current = record.state;
      const message =
        error instanceof Error
          ? error.message
          : "Unknown image-generation error";
      const terminal = attemptNumber >= BOOK_MODE_MAX_PAGE_ATTEMPTS;
      const failed: BookModeRunState = {
        ...current,
        status: terminal
          ? "failed"
          : record.stopRequested
            ? "stopped"
            : "running",
        errorMessage: terminal
          ? `Page ${pageNumber} failed after its one retry: ${message}`
          : record.stopRequested
            ? `Stopped after page ${pageNumber}; the current attempt did not complete.`
            : `Page ${pageNumber} failed once; one retry remains.`,
        pages: current.pages.map(item =>
          item.pageNumber === pageNumber
            ? {
                ...item,
                status: terminal ? "failed" : "pending",
                error: message,
              }
            : item
        ),
        updatedAt: new Date().toISOString(),
      };
      await saveRunState(failed, record.stopRequested);
      const latest = await getBookModeRun(runId);
      throw new BookModeError(
        failed.errorMessage ?? `Page ${pageNumber} failed.`,
        502,
        latest
      );
    }
  } finally {
    await releasePageLease(runId, token);
  }
}

function assertTrustedStudioStorageUrl(url: string): void {
  const base = ENV.supabaseUrl.replace(/\/+$/, "");
  if (
    !base ||
    !url.startsWith(`${base}/storage/v1/object/public/production-studio/`)
  ) {
    throw new BookModeError(
      "A page image is not in the Studio's own storage.",
      400
    );
  }
}

export async function finalizeBookModeRun(
  runId: string
): Promise<BookModeRunState> {
  const record = await findBookModeRecord(runId);
  if (!record) throw new BookModeError("Book Mode run not found.", 404);
  if (record.activePage !== null) {
    throw new BookModeError(
      "Wait for the current page to finish before assembling the PDF.",
      409,
      record.state
    );
  }
  if (record.stopRequested || record.state.status === "stopped") {
    throw new BookModeError(
      "Resume the stopped run before assembling its PDF.",
      409,
      record.state
    );
  }
  const state = record.state;
  if (state.status === "complete" && state.pdfUrl) return state;
  if (
    state.pages.length !== state.pageCount ||
    state.pages.some(page => page.status !== "complete" || !page.imageUrl)
  ) {
    throw new BookModeError(
      "Every planned page must be complete before PDF assembly.",
      409,
      state
    );
  }

  const pageContents = [];
  for (const page of [...state.pages].sort(
    (left, right) => left.pageNumber - right.pageNumber
  )) {
    const imageUrl = page.imageUrl as string;
    assertTrustedStudioStorageUrl(imageUrl);
    const response = await fetch(imageUrl, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok)
      throw new BookModeError(
        `Could not load page ${page.pageNumber} for the PDF.`,
        502,
        state
      );
    pageContents.push({
      imageBuffer: Buffer.from(await response.arrayBuffer()),
      addBranding: false,
    });
  }

  const pdfBuffer = await assemblePdf(
    pageContents,
    "off",
    false,
    getQuickCreatePageSizePoints(state.sizePreset as SizePreset)
  );
  const { url: pdfUrl } = await storagePut(
    `products/book-mode/${runId}/${state.filename}`,
    pdfBuffer,
    "application/pdf"
  );
  const completed: BookModeRunState = {
    ...state,
    status: "complete",
    pdfUrl,
    errorMessage: null,
    updatedAt: new Date().toISOString(),
  };
  await updateBookModeRunRecord(
    runId,
    { state: completed, stopRequested: false },
    { stopRequested: false }
  );
  const latest = await getBookModeRun(runId);
  if (latest.status !== "complete") {
    throw new BookModeError(
      "The run was stopped before PDF assembly completed.",
      409,
      latest
    );
  }
  return latest;
}
