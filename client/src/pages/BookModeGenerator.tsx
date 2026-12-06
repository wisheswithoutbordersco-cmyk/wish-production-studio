import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Circle,
  Download,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Square,
} from "lucide-react";
import {
  BOOK_MODE_FULL_COLOR_PRODUCT_TYPE,
  BOOK_MODE_MAX_PAGE_ATTEMPTS,
  BOOK_MODE_MAX_PAGES,
  BOOK_MODE_PRODUCT_TYPE,
  BOOK_MODE_PRODUCT_TYPES,
  estimateBookModeCost,
  type BookModePlan,
  type BookModeProductType,
  type BookModeRunState,
} from "@shared/bookMode";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

const DRAFT_STORAGE_KEY = "wish-production-studio.book-mode.draft.v1";
const RUN_STORAGE_KEY = "wish-production-studio.book-mode.run-id.v1";
const DISMISSED_RUN_STORAGE_KEY =
  "wish-production-studio.book-mode.dismissed-run.v1";

const SIZE_OPTIONS = [
  { id: "8.5x11-portrait", label: "8.5 × 11 in · Portrait" },
  { id: "8.5x11-landscape", label: "8.5 × 11 in · Landscape" },
  { id: "11x14", label: "11 × 14 in · Portrait" },
  { id: "16x20", label: "16 × 20 in · Portrait" },
  { id: "square", label: "10 × 10 in · Square" },
] as const;

type SizePreset = (typeof SIZE_OPTIONS)[number]["id"];
interface DraftState {
  productType: BookModeProductType;
  pageCount: number;
  subject: string;
  theme: string;
  sizePreset: SizePreset;
  plan: BookModePlan | null;
}
interface ApiEnvelope<T> {
  run?: T;
  plan?: BookModePlan;
  estimate?: ReturnType<typeof estimateBookModeCost>;
  error?: string;
  retryAvailable?: boolean;
}

class BookModeApiError extends Error {
  constructor(
    message: string,
    readonly run?: BookModeRunState
  ) {
    super(message);
    this.name = "BookModeApiError";
  }
}

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    throw new BookModeApiError(
      error instanceof Error ? error.message : "Network request failed."
    );
  }
  const body = (await response.json().catch(() => ({}))) as ApiEnvelope<T>;
  if (!response.ok) {
    throw new BookModeApiError(
      body.error || `Request failed (${response.status}).`,
      body.run as BookModeRunState | undefined
    );
  }
  return body as T;
}

function jsonPost(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

function isValidDraft(value: unknown): value is DraftState {
  if (!value || typeof value !== "object") return false;
  const draft = value as Partial<DraftState>;
  return (
    BOOK_MODE_PRODUCT_TYPES.includes(
      draft.productType as BookModeProductType
    ) &&
    typeof draft.pageCount === "number" &&
    Number.isInteger(draft.pageCount) &&
    draft.pageCount >= 1 &&
    draft.pageCount <= BOOK_MODE_MAX_PAGES &&
    typeof draft.subject === "string" &&
    typeof draft.theme === "string" &&
    SIZE_OPTIONS.some(option => option.id === draft.sizePreset) &&
    (draft.plan === null ||
      Boolean(
        draft.plan &&
          Array.isArray(draft.plan.pages) &&
          draft.plan.productType === draft.productType
      ))
  );
}

function safeStore(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Book Mode request failed.";
}

function formatUsd(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 5,
    maximumFractionDigits: 5,
  }).format(amount);
}

function needsPageAttempt(page: BookModeRunState["pages"][number]): boolean {
  return (
    page.status !== "complete" && page.attempts < BOOK_MODE_MAX_PAGE_ATTEMPTS
  );
}

export default function BookModeGenerator() {
  const [productType, setProductType] = useState<BookModeProductType>(
    BOOK_MODE_PRODUCT_TYPE
  );
  const [pageCount, setPageCount] = useState(10);
  const [subject, setSubject] = useState("");
  const [theme, setTheme] = useState("");
  const [sizePreset, setSizePreset] = useState<SizePreset>("8.5x11-portrait");
  const [plan, setPlan] = useState<BookModePlan | null>(null);
  const [run, setRun] = useState<BookModeRunState | null>(null);
  const [isPlanning, setIsPlanning] = useState(false);
  const [isStartingRun, setIsStartingRun] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [currentPage, setCurrentPage] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState("");
  const [storageWarning, setStorageWarning] = useState("");
  const runRef = useRef<BookModeRunState | null>(null);
  const runningRef = useRef(false);
  const stopRequestedRef = useRef(false);
  const goInProgressRef = useRef(false);
  const mountedRef = useRef(false);

  const setRunState = useCallback((next: BookModeRunState | null) => {
    runRef.current = next;
    if (mountedRef.current) setRun(next);
    if (next) {
      safeStore(RUN_STORAGE_KEY, next.id);
      if (
        !safeStore(
          "wish-production-studio.book-mode.last-state.v1",
          JSON.stringify(next)
        )
      ) {
        setStorageWarning(
          "The Studio could not cache a local copy; the server still holds the saved plan and progress."
        );
      }
    }
  }, []);

  const saveDraft = useCallback(
    (nextPlan: BookModePlan | null = plan) => {
      const draft: DraftState = {
        productType,
        pageCount,
        subject,
        theme,
        sizePreset,
        plan: nextPlan,
      };
      if (!safeStore(DRAFT_STORAGE_KEY, JSON.stringify(draft))) {
        setStorageWarning(
          "The approved plan could not be cached in this browser. Once you press GO, the server saves it before any image generation."
        );
      }
    },
    [pageCount, plan, productType, sizePreset, subject, theme]
  );

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    try {
      const draftText = window.localStorage.getItem(DRAFT_STORAGE_KEY);
      if (draftText) {
        const parsed: unknown = JSON.parse(draftText);
        if (isValidDraft(parsed)) {
          setProductType(parsed.productType);
          setPageCount(parsed.pageCount);
          setSubject(parsed.subject);
          setTheme(parsed.theme);
          setSizePreset(parsed.sizePreset);
          setPlan(parsed.plan);
        }
      }
    } catch {
      setStorageWarning(
        "A saved local draft could not be read. You can still create a new plan."
      );
    }

    const restoreRun = async () => {
      let savedId = "";
      try {
        savedId = window.localStorage.getItem(RUN_STORAGE_KEY) || "";
      } catch {
        // The API's latest-run recovery below remains available.
      }
      try {
        let restored: BookModeRunState | undefined;
        if (savedId) {
          try {
            const response = await apiRequest<ApiEnvelope<BookModeRunState>>(
              `/api/book-mode/runs/${encodeURIComponent(savedId)}`
            );
            restored = response.run;
          } catch {
            restored = undefined;
          }
        }
        if (!restored) {
          const dismissedId =
            window.localStorage.getItem(DISMISSED_RUN_STORAGE_KEY) || "";
          const latestResponse = await apiRequest<
            ApiEnvelope<BookModeRunState>
          >("/api/book-mode/runs/latest");
          if (latestResponse.run && latestResponse.run.id !== dismissedId)
            restored = latestResponse.run;
        }
        if (!cancelled && restored) {
          setProductType(restored.productType);
          setRunState(restored);
        }
      } catch {
        // No saved run is a normal first-use state.
      }
    };
    void restoreRun();

    return () => {
      mountedRef.current = false;
      cancelled = true;
      if (runningRef.current && runRef.current) {
        stopRequestedRef.current = true;
        void fetch(
          `/api/book-mode/runs/${encodeURIComponent(runRef.current.id)}/stop`,
          { method: "POST" }
        ).catch(() => {});
      }
    };
  }, [setRunState]);

  useEffect(() => {
    saveDraft();
  }, [saveDraft]);

  const budgetPageCount = run?.pageCount ?? pageCount;
  const budgetSizePreset = run?.sizePreset ?? sizePreset;
  const estimate =
    Number.isInteger(budgetPageCount) &&
    budgetPageCount >= 1 &&
    budgetPageCount <= BOOK_MODE_MAX_PAGES
      ? estimateBookModeCost(budgetPageCount, budgetSizePreset)
      : null;

  const handleBuildPlan = async () => {
    setError("");
    setStatusMessage("");
    setIsPlanning(true);
    setPlan(null);
    try {
      const response = await apiRequest<ApiEnvelope<BookModePlan>>(
        "/api/book-mode/plan",
        jsonPost({
          productType,
          pageCount,
          subject,
          theme,
          sizePreset,
        })
      );
      if (!response.plan) throw new Error("The planner returned no plan.");
      setPlan(response.plan);
      saveDraft(response.plan);
      setStatusMessage(
        "Plan ready. Edit the character lock and page lines; the required style lock is fixed."
      );
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setIsPlanning(false);
    }
  };

  const editPlan = (update: (current: BookModePlan) => BookModePlan) => {
    setPlan(current => {
      if (!current) return current;
      const next = update(current);
      saveDraft(next);
      return next;
    });
  };

  const refreshRun = async (runId: string): Promise<BookModeRunState> => {
    const response = await apiRequest<ApiEnvelope<BookModeRunState>>(
      `/api/book-mode/runs/${encodeURIComponent(runId)}`
    );
    if (!response.run) throw new Error("Could not read the saved run.");
    setRunState(response.run);
    return response.run;
  };

  const executeRun = useCallback(
    async (startingRun: BookModeRunState, resume: boolean) => {
      if (runningRef.current) return;
      runningRef.current = true;
      stopRequestedRef.current = false;
      setIsRunning(true);
      setError("");
      setStatusMessage(
        resume ? "Resuming the saved checklist…" : "Saving the approved plan…"
      );
      let current = startingRun;
      try {
        if (resume || current.status === "stopped") {
          const resumed = await apiRequest<ApiEnvelope<BookModeRunState>>(
            `/api/book-mode/runs/${encodeURIComponent(current.id)}/resume`,
            { method: "POST" }
          );
          if (!resumed.run) throw new Error("Could not resume the saved run.");
          current = resumed.run;
          setRunState(current);
        }

        for (let index = 0; index < current.pages.length; index++) {
          if (stopRequestedRef.current) break;
          let page = current.pages[index];
          if (page.status === "complete") continue;
          if (page.status === "failed") {
            setError(
              current.errorMessage ||
                `Page ${page.pageNumber} failed after its one retry.`
            );
            break;
          }

          setCurrentPage(page.pageNumber);
          while (needsPageAttempt(page)) {
            if (stopRequestedRef.current) break;
            setStatusMessage(
              page.attempts === 0
                ? `Generating page ${page.pageNumber} of ${current.pageCount}…`
                : `Retrying page ${page.pageNumber} once…`
            );
            try {
              const response = await apiRequest<ApiEnvelope<BookModeRunState>>(
                `/api/book-mode/runs/${encodeURIComponent(current.id)}/pages/${page.pageNumber}/attempt`,
                { method: "POST" }
              );
              if (!response.run)
                throw new Error("Page request returned no run state.");
              current = response.run;
              setRunState(current);
            } catch (attemptError) {
              if (
                attemptError instanceof BookModeApiError &&
                attemptError.run
              ) {
                current = attemptError.run;
                setRunState(current);
              } else {
                try {
                  current = await refreshRun(current.id);
                } catch {
                  setError(errorMessage(attemptError));
                  break;
                }
              }
              page = current.pages[index];
              if (stopRequestedRef.current || current.status === "stopped")
                break;
              if (
                page.status === "pending" &&
                page.attempts < BOOK_MODE_MAX_PAGE_ATTEMPTS
              ) {
                setStatusMessage(
                  `Page ${page.pageNumber} failed once. One retry is starting…`
                );
                continue;
              }
              if (page.status === "generating") {
                // A lost browser response may leave a live server request. Do not
                // issue a second request until the durable page state settles.
                const waitUntil = Date.now() + 210_000;
                while (
                  Date.now() < waitUntil &&
                  page.status === "generating" &&
                  !stopRequestedRef.current
                ) {
                  await new Promise(resolve => setTimeout(resolve, 3_000));
                  try {
                    current = await refreshRun(current.id);
                    page = current.pages[index];
                  } catch {
                    break;
                  }
                }
                if (page.status === "complete") break;
                if (
                  page.status === "pending" &&
                  page.attempts < BOOK_MODE_MAX_PAGE_ATTEMPTS &&
                  !stopRequestedRef.current
                )
                  continue;
              }
              setError(
                current.errorMessage ||
                  `Page ${page.pageNumber} failed. The run has stopped; no later pages were generated.`
              );
              break;
            }
            page = current.pages[index];
            if (page.status === "complete") {
              setStatusMessage(
                `Page ${page.pageNumber} of ${current.pageCount} complete.`
              );
              break;
            }
            if (page.status === "failed") {
              setError(
                current.errorMessage ||
                  `Page ${page.pageNumber} failed after its one retry.`
              );
              break;
            }
          }

          if (stopRequestedRef.current || current.status === "stopped") break;
          if (current.pages[index]?.status === "failed") break;
        }

        if (stopRequestedRef.current) {
          try {
            const response = await apiRequest<ApiEnvelope<BookModeRunState>>(
              `/api/book-mode/runs/${encodeURIComponent(current.id)}/stop`,
              { method: "POST" }
            );
            if (response.run) current = response.run;
            setRunState(current);
          } catch (stopError) {
            setError(
              `Stop requested. Saved progress will still resume later. ${errorMessage(stopError)}`
            );
          }
          setStatusMessage(
            "Stopped between pages. Completed pages are saved; Resume starts at the next unchecked page."
          );
        } else if (current.pages.every(page => page.status === "complete")) {
          setStatusMessage(
            "All pages are ready. Assembling the PDF in page order…"
          );
          const response = await apiRequest<ApiEnvelope<BookModeRunState>>(
            `/api/book-mode/runs/${encodeURIComponent(current.id)}/finalize`,
            { method: "POST" }
          );
          if (!response.run)
            throw new Error("PDF assembly returned no run state.");
          current = response.run;
          setRunState(current);
          setStatusMessage(
            "Book complete. The print-ready PDF is ready to download."
          );
        } else if (current.status === "failed") {
          setStatusMessage(
            "Run stopped after the single retry. Review the failed page; no later pages were generated."
          );
        } else if (current.status !== "stopped") {
          setStatusMessage(
            "Run paused. Resume will continue from the next unchecked page."
          );
        }
      } catch (runError) {
        if (runError instanceof BookModeApiError && runError.run) {
          current = runError.run;
          setRunState(current);
        }
        setError(errorMessage(runError));
        setStatusMessage(
          "Progress is saved. Resolve the issue, then resume the run."
        );
      } finally {
        runningRef.current = false;
        if (mountedRef.current) setIsRunning(false);
        setCurrentPage(null);
      }
    },
    [setRunState]
  );

  const handleGo = async () => {
    if (!plan || !estimate || run || goInProgressRef.current) return;
    goInProgressRef.current = true;
    setIsStartingRun(true);
    setError("");
    setStatusMessage(
      "Saving the reviewed plan before the first image request…"
    );
    try {
      const response = await apiRequest<ApiEnvelope<BookModeRunState>>(
        "/api/book-mode/runs",
        jsonPost({ plan, sizePreset })
      );
      if (!response.run) throw new Error("Could not save the approved plan.");
      setRunState(response.run);
      await executeRun(response.run, false);
    } catch (runError) {
      setError(errorMessage(runError));
      setStatusMessage(
        "No image generation was started unless a saved run is shown below."
      );
    } finally {
      goInProgressRef.current = false;
      setIsStartingRun(false);
    }
  };

  const handleStop = async () => {
    stopRequestedRef.current = true;
    const activeRun = runRef.current;
    if (!activeRun) return;
    setStatusMessage(
      "Stop requested. The current page may finish; no next page will start."
    );
    try {
      const response = await apiRequest<ApiEnvelope<BookModeRunState>>(
        `/api/book-mode/runs/${encodeURIComponent(activeRun.id)}/stop`,
        { method: "POST" }
      );
      if (response.run) setRunState(response.run);
    } catch (stopError) {
      setError(
        `The stop request could not be confirmed. ${errorMessage(stopError)}`
      );
    }
  };

  const handleResume = async () => {
    if (!run) return;
    await executeRun(run, true);
  };

  const startNewBook = () => {
    if (run) safeStore(DISMISSED_RUN_STORAGE_KEY, run.id);
    try {
      window.localStorage.removeItem(RUN_STORAGE_KEY);
      window.localStorage.removeItem(
        "wish-production-studio.book-mode.last-state.v1"
      );
      window.localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {
      // The in-memory reset still works for this session.
    }
    setRunState(null);
    setPlan(null);
    setPageCount(10);
    setSubject("");
    setTheme("");
    setSizePreset("8.5x11-portrait");
    setError("");
    setStatusMessage("");
  };

  const progress = run
    ? Math.round(
        (run.pages.filter(page => page.status === "complete").length /
          run.pageCount) *
          100
      )
    : 0;
  const isRunResumable = Boolean(
    run && run.status !== "complete" && run.status !== "failed"
  );
  const hasActiveRun = Boolean(
    run &&
      (run.status === "ready" ||
        run.status === "running" ||
        run.status === "stopped")
  );

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Card className="border-border/50 bg-card">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-primary" /> Book Mode
          </CardTitle>
          <CardDescription>
            Choose a coloring book or a full-color book. Review its style lock
            and every page first; nothing is sent to the image generator before
            GO.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
            <div className="space-y-2">
              <Label htmlFor="book-mode-product">Product type</Label>
              <Select
                value={run?.productType ?? productType}
                onValueChange={value =>
                  setProductType(value as BookModeProductType)
                }
                disabled={
                  Boolean(plan) ||
                  Boolean(run) ||
                  isPlanning ||
                  isStartingRun ||
                  isRunning
                }
              >
                <SelectTrigger id="book-mode-product">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={BOOK_MODE_PRODUCT_TYPE}>
                    Coloring book · black and white
                  </SelectItem>
                  <SelectItem value={BOOK_MODE_FULL_COLOR_PRODUCT_TYPE}>
                    Full-color book
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="book-mode-page-count">
                Pages (1–{BOOK_MODE_MAX_PAGES})
              </Label>
              <Input
                id="book-mode-page-count"
                type="number"
                min={1}
                max={BOOK_MODE_MAX_PAGES}
                step={1}
                value={pageCount}
                onChange={event => setPageCount(Number(event.target.value))}
                disabled={
                  Boolean(plan) ||
                  Boolean(run) ||
                  isPlanning ||
                  isStartingRun ||
                  isRunning
                }
              />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="book-mode-subject">
                Main character or subject
              </Label>
              <Input
                id="book-mode-subject"
                value={subject}
                maxLength={300}
                onChange={event => setSubject(event.target.value)}
                placeholder="A cheerful fox"
                disabled={
                  Boolean(plan) ||
                  Boolean(run) ||
                  isPlanning ||
                  isStartingRun ||
                  isRunning
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="book-mode-theme">Theme</Label>
              <Input
                id="book-mode-theme"
                value={theme}
                maxLength={200}
                onChange={event => setTheme(event.target.value)}
                placeholder="Ocean exploration"
                disabled={
                  Boolean(plan) ||
                  Boolean(run) ||
                  isPlanning ||
                  isStartingRun ||
                  isRunning
                }
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Two quick lines: who/what the book follows, and the theme. Example:
            “A cheerful fox” + “Ocean exploration.”
          </p>

          <div className="space-y-2">
            <Label htmlFor="book-mode-size">Page size</Label>
            <Select
              value={sizePreset}
              onValueChange={value => setSizePreset(value as SizePreset)}
              disabled={Boolean(run) || isStartingRun || isRunning}
            >
              <SelectTrigger id="book-mode-size">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SIZE_OPTIONS.map(option => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {estimate && (
            <div
              className="rounded-lg border border-white/10 bg-black/20 p-3 text-sm"
              aria-live="polite"
            >
              <p className="font-medium">
                Before GO: estimated image-output charges
              </p>
              <p className="mt-1 text-muted-foreground">
                {estimate.plannedPages} pages · API size{" "}
                {estimate.apiRequestSize} · high quality.
              </p>
              <p className="mt-1 text-muted-foreground">
                Base — {estimate.firstAttemptModel}: {estimate.plannedPages} ×{" "}
                {estimate.firstAttemptOutputTokensPerPage.toLocaleString(
                  "en-US"
                )}{" "}
                output tokens per page ≈{" "}
                {formatUsd(estimate.estimatedImageOutputCostUsd)}.
              </p>
              <p className="mt-1 text-muted-foreground">
                Retry reserve — {estimate.retryModel}: up to{" "}
                {estimate.plannedPages} ×{" "}
                {estimate.retryOutputTokensPerPage.toLocaleString("en-US")}{" "}
                output tokens per page ≈{" "}
                {formatUsd(estimate.estimatedRetryReserveUsd)}.
              </p>
              <p className="mt-1 font-medium">
                Maximum estimate:{" "}
                {formatUsd(estimate.maximumImageOutputCostUsd)} for{" "}
                {estimate.maximumImageCallsIncludingOneRetryPerPage} image
                attempts.
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Approximate image-output token charges at OpenAI’s published
                rate of $30 per million tokens. This excludes image prompt-input
                tokens and the text-plan call; actual charges can vary. See the{" "}
                <a
                  className="underline"
                  href="https://developers.openai.com/api/docs/guides/image-generation#calculating-costs"
                  target="_blank"
                  rel="noreferrer"
                >
                  OpenAI cost calculator
                </a>
                .
              </p>
            </div>
          )}

          {!plan ? (
            <Button
              onClick={handleBuildPlan}
              disabled={
                isPlanning ||
                isRunning ||
                !Number.isInteger(pageCount) ||
                pageCount < 1 ||
                pageCount > BOOK_MODE_MAX_PAGES ||
                !subject.trim() ||
                !theme.trim()
              }
              className="w-full"
              size="lg"
            >
              {isPlanning ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="mr-2 h-4 w-4" />
              )}
              {isPlanning ? "Writing plan…" : `Build ${pageCount}‑page plan`}
            </Button>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                onClick={handleGo}
                disabled={
                  isStartingRun || isRunning || isPlanning || Boolean(run)
                }
                className="flex-1"
                size="lg"
              >
                {isStartingRun ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : null}
                <Play className="mr-2 h-4 w-4" /> GO — Generate {plan.pageCount}{" "}
                Pages
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setPlan(null);
                  setError("");
                  setStatusMessage("");
                }}
                disabled={
                  isPlanning || isStartingRun || isRunning || Boolean(run)
                }
              >
                <RefreshCw className="mr-2 h-4 w-4" /> New plan
              </Button>
            </div>
          )}
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            GO saves this approved plan before the first image request. A page
            gets one initial attempt and one retry; after a second failure the
            run stops. STOP prevents the next page from starting. Completed
            pages and retry counts are saved for resume.
          </p>
        </CardContent>
      </Card>

      <Card className="border-border/50 bg-card">
        <CardHeader>
          <CardTitle className="text-sm font-medium">
            Plan review &amp; progress
          </CardTitle>
          <CardDescription>
            Edit the character lock and page lines before generation. The fixed
            style lock is reused on every page.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {plan && !run && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="book-mode-character-lock">
                  Character lock · repeated word-for-word
                </Label>
                <Textarea
                  id="book-mode-character-lock"
                  value={plan.characterLock}
                  maxLength={1_000}
                  rows={2}
                  onChange={event =>
                    editPlan(current => ({
                      ...current,
                      characterLock: event.target.value,
                    }))
                  }
                  disabled={isPlanning || isStartingRun || isRunning}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="book-mode-style-lock">
                  Style lock · fixed and repeated on every page
                </Label>
                <Textarea
                  id="book-mode-style-lock"
                  value={plan.styleLock}
                  rows={2}
                  readOnly
                  aria-readonly="true"
                />
              </div>
              <div className="space-y-2">
                <h3 className="text-sm font-medium">
                  Page checklist · {plan.pages.length} pages
                </h3>
                <div className="max-h-[32rem] space-y-3 overflow-y-auto pr-1">
                  {plan.pages.map((page, index) => (
                    <div
                      key={index}
                      className="space-y-2 rounded-lg border border-white/10 p-3"
                    >
                      <Label htmlFor={`book-mode-title-${index}`}>
                        Page {index + 1} title
                      </Label>
                      <Input
                        id={`book-mode-title-${index}`}
                        value={page.title}
                        maxLength={100}
                        onChange={event =>
                          editPlan(current => ({
                            ...current,
                            pages: current.pages.map((item, itemIndex) =>
                              itemIndex === index
                                ? { ...item, title: event.target.value }
                                : item
                            ),
                          }))
                        }
                        disabled={isPlanning || isStartingRun || isRunning}
                      />
                      <Label htmlFor={`book-mode-scene-${index}`}>
                        Scene · 1–2 lines
                      </Label>
                      <Textarea
                        id={`book-mode-scene-${index}`}
                        value={page.scene}
                        maxLength={500}
                        rows={2}
                        onChange={event =>
                          editPlan(current => ({
                            ...current,
                            pages: current.pages.map((item, itemIndex) =>
                              itemIndex === index
                                ? { ...item, scene: event.target.value }
                                : item
                            ),
                          }))
                        }
                        disabled={isPlanning || isStartingRun || isRunning}
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {run && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-medium">
                    {run.status === "complete"
                      ? run.productType === BOOK_MODE_FULL_COLOR_PRODUCT_TYPE
                        ? "Full-color book complete"
                        : "Coloring book complete"
                      : `Page ${currentPage ?? Math.min(run.pages.filter(page => page.status === "complete").length + 1, run.pageCount)} of ${run.pageCount}`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {
                      run.pages.filter(page => page.status === "complete")
                        .length
                    }{" "}
                    / {run.pageCount} pages saved ·{" "}
                    {run.pages.reduce(
                      (total, page) => total + page.attempts,
                      0
                    )}{" "}
                    image attempts used
                  </p>
                </div>
                <div className="flex gap-2">
                  {isRunning ? (
                    <Button
                      type="button"
                      variant="destructive"
                      onClick={handleStop}
                    >
                      <Square className="mr-2 h-4 w-4" /> STOP
                    </Button>
                  ) : isRunResumable ? (
                    <Button type="button" onClick={handleResume}>
                      <Play className="mr-2 h-4 w-4" /> Resume
                    </Button>
                  ) : null}
                </div>
              </div>
              <Progress
                value={progress}
                aria-label={`Book Mode progress ${progress}%`}
              />
              {statusMessage && (
                <p
                  role="status"
                  aria-live="polite"
                  className="text-sm text-muted-foreground"
                >
                  {statusMessage}
                </p>
              )}
              {run.errorMessage && (
                <p className="rounded-md border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200">
                  {run.errorMessage}
                </p>
              )}
              <div className="max-h-[32rem] space-y-2 overflow-y-auto pr-1">
                {run.pages.map(page => (
                  <div
                    key={page.pageNumber}
                    className="flex items-center gap-3 rounded-lg border border-white/10 p-2"
                  >
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded bg-black/30">
                      {page.imageUrl ? (
                        <img
                          src={page.imageUrl}
                          alt={`Generated page ${page.pageNumber}`}
                          className="h-full w-full object-cover"
                        />
                      ) : page.status === "generating" ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : page.status === "complete" ? (
                        <Check className="h-4 w-4 text-green-400" />
                      ) : page.status === "failed" ? (
                        <AlertCircle className="h-4 w-4 text-red-400" />
                      ) : (
                        <Circle className="h-3 w-3 text-white/30" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        {page.pageNumber}. {page.title}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {page.status === "complete"
                          ? "Done"
                          : page.status === "generating"
                            ? `Generating · attempt ${page.attempts} of ${BOOK_MODE_MAX_PAGE_ATTEMPTS}`
                            : page.status === "failed"
                              ? `Failed · ${page.attempts} attempts`
                              : page.attempts > 0 &&
                                  page.attempts < BOOK_MODE_MAX_PAGE_ATTEMPTS
                                ? "Retry available"
                                : "Not started"}
                      </p>
                      {page.error && page.status === "failed" && (
                        <p className="mt-1 text-xs text-red-300">
                          {page.error}
                        </p>
                      )}
                    </div>
                    {page.imageUrl && (
                      <a
                        href={page.imageUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="shrink-0 text-xs text-primary underline"
                      >
                        View PNG
                      </a>
                    )}
                  </div>
                ))}
              </div>
              {run.pdfUrl && (
                <a
                  href={run.pdfUrl}
                  download={run.filename}
                  className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
                >
                  <Download className="mr-2 h-4 w-4" /> Download {run.filename}
                </a>
              )}
              {run.status === "stopped" && (
                <p className="flex items-center gap-2 text-xs text-amber-200">
                  <Pause className="h-3.5 w-3.5" />
                  Stopped safely. Resume continues at the next unchecked page.
                </p>
              )}
              {run.status === "failed" && (
                <p className="text-xs text-muted-foreground">
                  No automatic retry remains for the failed page. No later pages
                  were generated.
                </p>
              )}
              {hasActiveRun && !isRunning && run.status !== "stopped" && (
                <p className="text-xs text-muted-foreground">
                  This run is saved. Press Resume to continue it.
                </p>
              )}
              <Button
                type="button"
                variant="outline"
                className="w-full"
                onClick={startNewBook}
                disabled={isRunning}
              >
                Start a new book
              </Button>
            </div>
          )}

          {!plan && !run && !isPlanning && (
            <div className="flex h-56 flex-col items-center justify-center text-center text-muted-foreground">
              <Sparkles className="mb-3 h-10 w-10 opacity-30" />
              <p className="text-sm">
                Build a plan to review the character lock, style lock, and every
                page scene.
              </p>
              <p className="mt-2 text-xs">
                No image-generation requests are made while planning or editing.
              </p>
            </div>
          )}
          {isPlanning && (
            <div className="flex h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Writing the book
              plan. No images are being generated.
            </div>
          )}
          {statusMessage && !run && (
            <p
              role="status"
              aria-live="polite"
              className="text-sm text-muted-foreground"
            >
              {statusMessage}
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-md border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200"
            >
              {error}
            </p>
          )}
          {storageWarning && (
            <p role="status" className="text-xs text-amber-200">
              {storageWarning}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
