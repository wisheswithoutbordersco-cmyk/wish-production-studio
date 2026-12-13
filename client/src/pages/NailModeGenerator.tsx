import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Circle, Download, FileImage, Loader2, Pause, Play, Sparkles, Square, WandSparkles } from "lucide-react";
import {
  NAIL_MODE_DESIGNS,
  NAIL_MODE_MAX_REFERENCE_BYTES,
  NAIL_MODE_MAX_TASK_ATTEMPTS,
  NAIL_MODE_MAIN_SHAPE_REVISION_INSTRUCTION,
  NAIL_MODE_SPIDER_LINE_ART_RETRY_INSTRUCTION,
  NAIL_MODE_STAGES,
  buildDefaultNailModePlan,
  estimateNailModeCost,
  estimateNailModeMainShapeRevision,
  type NailModeCostEstimate,
  type NailModePlan,
  type NailModeRunState,
  type NailModeSingleImageEstimate,
  type NailModeTaskState,
} from "@shared/nailMode";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

const DRAFT_KEY = "wish-production-studio.nail-mode.draft.v1";
const RUN_KEY = "wish-production-studio.nail-mode.run-id.v1";
type ApiEnvelope<T> = { plan?: NailModePlan; estimate?: NailModeCostEstimate; revisionEstimate?: NailModeSingleImageEstimate; run?: T; error?: string };
class NailModeApiError extends Error {
  constructor(message: string, readonly run?: NailModeRunState) { super(message); this.name = "NailModeApiError"; }
}
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(url, init); }
  catch (error) { throw new NailModeApiError(error instanceof Error ? error.message : "Network request failed."); }
  const body = await response.json().catch(() => ({})) as ApiEnvelope<T>;
  if (!response.ok) throw new NailModeApiError(body.error || `Request failed (${response.status}).`, body.run as NailModeRunState | undefined);
  return body as T;
}
function jsonPost(value: unknown): RequestInit { return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }; }
async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...Array.from(bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length))));
  }
  return window.btoa(binary);
}
function usd(value: number): string { return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 5, maximumFractionDigits: 5 }).format(value); }
function persist(key: string, value: string): void { try { window.localStorage.setItem(key, value); } catch { /* Supabase remains the saved run source. */ } }
function taskStatus(task: NailModeTaskState): string {
  if (task.status === "generating") return "Generating";
  if (task.status === "failed") return "Failed";
  if (task.status === "complete" && task.reviewApproved) return "Approved";
  if (task.status === "complete") return "Awaiting review";
  return task.attempts > 0 ? "Retry available" : "Not generated";
}
function describeTask(kind: NailModeTaskState["taskKind"]): string {
  if (kind === "cover") return "Cover artwork";
  if (kind === "color-design") return "Full-color source motif";
  if (kind === "line-design") return "Outline edit from its matching source motif";
  return "One layer of the hero nail sequence";
}

export default function NailModeGenerator() {
  const initial = useMemo(() => buildDefaultNailModePlan(), []);
  const [productName, setProductName] = useState(initial.productName);
  const [lookDescription, setLookDescription] = useState(initial.lookDescription);
  const [heroDesignId, setHeroDesignId] = useState<string>(initial.heroDesignId);
  const [plan, setPlan] = useState<NailModePlan | null>(null);
  const [estimate, setEstimate] = useState<NailModeCostEstimate | null>(null);
  const [run, setRun] = useState<NailModeRunState | null>(null);
  const [isPlanning, setIsPlanning] = useState(false);
  const [isApprovingPlan, setIsApprovingPlan] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isApprovingTask, setIsApprovingTask] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [revisionReferenceFile, setRevisionReferenceFile] = useState<File | null>(null);
  const [isForkingRevision, setIsForkingRevision] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [restored, setRestored] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const activeRef = useRef(false);

  const persistDraft = useCallback((next: NailModePlan | null = plan) => {
    persist(DRAFT_KEY, JSON.stringify({ productName, lookDescription, heroDesignId, plan: next }));
  }, [heroDesignId, lookDescription, plan, productName]);
  useEffect(() => { if (hydrated && !run) persistDraft(); }, [hydrated, persistDraft, run]);
  useEffect(() => {
    let cancelled = false;
    try {
      const saved = window.localStorage.getItem(DRAFT_KEY);
      if (saved) {
        const draft = JSON.parse(saved) as { productName?: string; lookDescription?: string; heroDesignId?: string; plan?: NailModePlan | null };
        if (typeof draft.productName === "string") setProductName(draft.productName);
        if (typeof draft.lookDescription === "string") setLookDescription(draft.lookDescription);
        if (typeof draft.heroDesignId === "string") setHeroDesignId(draft.heroDesignId);
        if (draft.plan && Array.isArray(draft.plan.designs) && Array.isArray(draft.plan.steps)) setPlan(draft.plan);
      }
    } catch { /* Start with the default pilot brief. */ }
    setHydrated(true);
    const restore = async () => {
      let runId = "";
      try { runId = window.localStorage.getItem(RUN_KEY) || ""; } catch { /* Latest-run fallback below. */ }
      let restoredRun: NailModeRunState | undefined;
      if (runId) {
        try { restoredRun = (await request<ApiEnvelope<NailModeRunState>>(`/api/nail-mode/runs/${encodeURIComponent(runId)}`)).run; }
        catch { restoredRun = undefined; }
      }
      if (!restoredRun) {
        try { restoredRun = (await request<ApiEnvelope<NailModeRunState>>("/api/nail-mode/runs/latest")).run; }
        catch { restoredRun = undefined; }
      }
      if (!cancelled && restoredRun) {
        setRun(restoredRun);
        setPlan(restoredRun.plan);
        setProductName(restoredRun.plan.productName);
        setLookDescription(restoredRun.plan.lookDescription);
        setHeroDesignId(restoredRun.plan.heroDesignId);
        setEstimate(estimateNailModeCost(restoredRun.generatedImageCount));
        persist(RUN_KEY, restoredRun.id);
        setRestored(true);
      }
    };
    void restore();
    return () => { cancelled = true; };
  }, []);

  const updateRun = (next: NailModeRunState) => { setRun(next); persist(RUN_KEY, next.id); };
  const buildPlan = async () => {
    setError(""); setMessage(""); setIsPlanning(true); setPlan(null); setEstimate(null);
    try {
      const result = await request<ApiEnvelope<NailModePlan>>("/api/nail-mode/plan", jsonPost({ productName, lookDescription, heroDesignId }));
      if (!result.plan || !result.estimate) throw new Error("The planner returned an incomplete Nail Mode plan.");
      setPlan(result.plan); setEstimate(result.estimate); persistDraft(result.plan);
      setMessage("Plan ready. Review the motifs, steps, and estimate. No image-generation request has been made.");
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Could not build the Nail Mode plan."); }
    finally { setIsPlanning(false); }
  };
  const editPlan = (edit: (current: NailModePlan) => NailModePlan) => {
    setPlan(current => {
      if (!current) return current;
      const next = edit(current);
      persistDraft(next);
      return next;
    });
  };
  const approvePlan = async () => {
    if (!plan || !estimate || isApprovingPlan || run) return;
    setError(""); setMessage("Saving the approved plan. This action does not generate an image."); setIsApprovingPlan(true);
    try {
      const result = await request<ApiEnvelope<NailModeRunState>>("/api/nail-mode/runs", jsonPost({ approved: true, plan }));
      if (!result.run) throw new Error("The approved plan was not saved.");
      updateRun(result.run); setMessage("Approved plan saved. No images have been generated; each image requires a separate Generate click.");
    } catch (requestError) {
      if (requestError instanceof NailModeApiError && requestError.run) updateRun(requestError.run);
      setError(requestError instanceof Error ? requestError.message : "Could not save the approved plan.");
    } finally { setIsApprovingPlan(false); }
  };
  const tasks = run?.tasks ?? [];
  const awaitingReview = tasks.find(task => task.status === "complete" && !task.reviewApproved) ?? null;
  const nextTask = tasks.find(task => task.status !== "complete") ?? null;
  const allTasksApproved = Boolean(run && tasks.length > 0 && tasks.every(task => task.status === "complete" && task.reviewApproved));
  const spiderRetryPreview = tasks.find(task => task.id === "line-spider" && task.status === "generating" && task.attempts === 2 && task.sourceVersion === 1 && task.imageUrl) ?? null;
  const approvedCount = tasks.filter(task => task.reviewApproved).length;
  const progress = tasks.length ? Math.round(approvedCount / tasks.length * 100) : 0;
  const planLocked = Boolean(run || isApprovingPlan || isGenerating);
  const awaitingReviewNumber = awaitingReview ? tasks.indexOf(awaitingReview) + 1 : 0;
  const canRetrySpider = Boolean(
    run?.status === "ready" && awaitingReview && awaitingReviewNumber === 18 && awaitingReview.id === "line-spider" &&
    awaitingReview.taskKind === "line-design" && awaitingReview.designId === "spider" && awaitingReview.attempts === 1 &&
    awaitingReview.sourceVersion === 1 && !awaitingReview.reviewApproved,
  );
  const spiderRetryOutputEstimate = estimateNailModeCost(1).estimatedRetryReserveUsd;
  const revisionEstimate = estimateNailModeMainShapeRevision();
  const canForkMainShapeRevision = Boolean(
    run && !run.revision && run.status === "ready" && run.plan.productName === "Manor Nails No. 1" && run.plan.heroDesignId === "rose" &&
    run.plan.steps[1]?.layerPrompt.toLowerCase().includes("antique ivory") && tasks.length === 26 &&
    tasks.slice(0, 23).every(task => task.status === "complete" && task.reviewApproved && Boolean(task.sourceVersion) && Boolean(task.imageUrl)) &&
    tasks[23]?.id === "step-main-shape" && tasks[23].status === "complete" && tasks[23].reviewApproved &&
    tasks[24]?.id === "step-detail" && tasks[24].status === "complete" && tasks[24].reviewApproved &&
    tasks[25]?.id === "step-top-coat" && tasks[25].status === "complete" && !tasks[25].reviewApproved && Boolean(tasks[25].sourceVersion),
  );

  const generateNext = async () => {
    if (!run || !nextTask || activeRef.current || isGenerating || awaitingReview) return;
    activeRef.current = true; setIsGenerating(true); setError(""); setMessage(`Generating one approved image: ${nextTask.title}…`);
    try {
      const result = await request<ApiEnvelope<NailModeRunState>>(`/api/nail-mode/runs/${encodeURIComponent(run.id)}/tasks/${tasks.indexOf(nextTask) + 1}/attempt`, { method: "POST" });
      if (!result.run) throw new Error("The image action returned no saved run state.");
      updateRun(result.run); setMessage(`${nextTask.title} is saved. Review it, then explicitly approve before generating the next image.`);
    } catch (requestError) {
      if (requestError instanceof NailModeApiError && requestError.run) updateRun(requestError.run);
      setError(requestError instanceof Error ? requestError.message : "Image generation failed.");
    } finally { activeRef.current = false; setIsGenerating(false); }
  };
  const forkMainShapeRevision = async () => {
    if (!run || !canForkMainShapeRevision || !revisionReferenceFile || activeRef.current || isForkingRevision || isGenerating) return;
    if (revisionReferenceFile.size <= 0 || revisionReferenceFile.size > NAIL_MODE_MAX_REFERENCE_BYTES) {
      setError(`Choose a non-empty rose reference image no larger than ${NAIL_MODE_MAX_REFERENCE_BYTES / (1024 * 1024)} MB.`);
      return;
    }
    if (!["image/jpeg", "image/png", "image/webp"].includes(revisionReferenceFile.type)) {
      setError("The rose reference must be a JPEG, PNG, or WebP image.");
      return;
    }
    activeRef.current = true; setIsForkingRevision(true); setError(""); setMessage("Saving a private revision fork. This copies approved history through Base color and does not generate an image.");
    try {
      const referenceBase64 = await fileToBase64(revisionReferenceFile);
      const result = await request<ApiEnvelope<NailModeRunState>>(
        `/api/nail-mode/runs/${encodeURIComponent(run.id)}/fork-main-shape`,
        jsonPost({ referenceBase64, referenceMimeType: revisionReferenceFile.type }),
      );
      if (!result.run) throw new Error("The Main shape revision fork was not saved.");
      updateRun(result.run);
      const estimate = result.revisionEstimate ?? revisionEstimate;
      setMessage(`Private revision fork saved; the original run is unchanged. One Main shape image is estimated at ${usd(estimate.estimatedImageOutputCostUsd)} for image output. Reference-image and text-input token costs are excluded. No image has been generated.`);
    } catch (requestError) {
      if (requestError instanceof NailModeApiError && requestError.run) updateRun(requestError.run);
      setError(requestError instanceof Error ? requestError.message : "Could not create the Main shape revision fork.");
    } finally { activeRef.current = false; setIsForkingRevision(false); }
  };
  const retrySpiderLineArt = async () => {
    if (!run || !awaitingReview || !canRetrySpider || activeRef.current || isGenerating) return;
    activeRef.current = true; setIsGenerating(true); setError(""); setMessage("Retrying only Spider line art from the approved full-color source at task 8…");
    try {
      const result = await request<ApiEnvelope<NailModeRunState>>(`/api/nail-mode/runs/${encodeURIComponent(run.id)}/tasks/18/retry-spider`, { method: "POST" });
      if (!result.run) throw new Error("The Spider simplification retry returned no saved run state.");
      updateRun(result.run); setMessage("Spider line-art attempt 2 is saved. Review the updated image; no other image was generated.");
    } catch (requestError) {
      if (requestError instanceof NailModeApiError && requestError.run) updateRun(requestError.run);
      setError(requestError instanceof Error ? requestError.message : "Could not retry Spider line art.");
    } finally { activeRef.current = false; setIsGenerating(false); }
  };
  const approveTask = async () => {
    if (!run || !awaitingReview || isApprovingTask || isGenerating || run.status === "running") return;
    setError(""); setMessage(`Approving ${awaitingReview.title}…`); setIsApprovingTask(true);
    try {
      const number = tasks.indexOf(awaitingReview) + 1;
      const result = await request<ApiEnvelope<NailModeRunState>>(`/api/nail-mode/runs/${encodeURIComponent(run.id)}/tasks/${number}/approve`, { method: "POST" });
      if (!result.run) throw new Error("The image approval was not saved.");
      updateRun(result.run); setMessage(`${awaitingReview.title} approved. The next image is available as a separate action.`);
    } catch (requestError) {
      if (requestError instanceof NailModeApiError && requestError.run) updateRun(requestError.run);
      setError(requestError instanceof Error ? requestError.message : "Could not approve the image.");
    } finally { setIsApprovingTask(false); }
  };
  const stopRun = async () => {
    if (!run || isStopping) return;
    setError(""); setMessage("Saving STOP. An image already in flight may finish, but no later image action will start."); setIsStopping(true);
    try {
      const result = await request<ApiEnvelope<NailModeRunState>>(`/api/nail-mode/runs/${encodeURIComponent(run.id)}/stop`, { method: "POST" });
      if (result.run) updateRun(result.run);
      setMessage("Stopped. Saved images remain private. Resume explicitly when ready.");
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Could not stop the run."); }
    finally { setIsStopping(false); }
  };
  const resumeRun = async () => {
    if (!run) return;
    setError(""); setMessage("Recovering the saved checklist…");
    try {
      const result = await request<ApiEnvelope<NailModeRunState>>(`/api/nail-mode/runs/${encodeURIComponent(run.id)}/resume`, { method: "POST" });
      if (!result.run) throw new Error("Could not resume the saved run.");
      updateRun(result.run); setMessage("Run resumed. Review any pending image before continuing.");
    } catch (requestError) {
      if (requestError instanceof NailModeApiError && requestError.run) updateRun(requestError.run);
      setError(requestError instanceof Error ? requestError.message : "Could not resume the run.");
    }
  };
  const finalize = async () => {
    if (!run || isFinalizing || !allTasksApproved) return;
    setError(""); setMessage("Composing the ten print-ready pages from the approved private images…"); setIsFinalizing(true);
    try {
      const result = await request<ApiEnvelope<NailModeRunState>>(`/api/nail-mode/runs/${encodeURIComponent(run.id)}/finalize`, { method: "POST" });
      if (!result.run) throw new Error("The assembly returned no saved run state.");
      updateRun(result.run); setMessage("Manor Nails No. 1 is assembled. The PDF and individual page PNGs are ready.");
    } catch (requestError) {
      if (requestError instanceof NailModeApiError && requestError.run) updateRun(requestError.run);
      setError(requestError instanceof Error ? requestError.message : "Nail Mode assembly failed.");
    } finally { setIsFinalizing(false); }
  };
  const resetForNewPlan = () => {
    setRun(null); setPlan(null); setEstimate(null); setError(""); setMessage("");
    const defaults = buildDefaultNailModePlan();
    setProductName(defaults.productName); setLookDescription(defaults.lookDescription); setHeroDesignId(defaults.heroDesignId);
    try { window.localStorage.removeItem(RUN_KEY); } catch { /* The saved server run remains intact. */ }
  };
  const priceEstimate = plan ? estimateNailModeCost(plan.generatedImageCount) : estimate;
  const activePreview = awaitingReview ?? spiderRetryPreview ?? (tasks.filter(task => task.status === "complete").at(-1) ?? null);
  const runFailed = run?.status === "failed" || Boolean(nextTask && nextTask.status === "failed");
  const canGenerate = Boolean(run && run.status === "ready" && nextTask && !awaitingReview && !runFailed && !allTasksApproved && !isGenerating);

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)]">
      <Card className="border-border/50 bg-card">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><WandSparkles className="h-5 w-5 text-primary" />Nail Mode</CardTitle>
          <CardDescription>Build a print-ready decal kit from one style-locked gothic set. Plan and estimate first; Lee approves the plan and every generated image. Each image is a separate action.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {run ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div><h3 className="text-lg font-semibold">{run.plan.productName}</h3><p className="text-xs text-muted-foreground">{run.productPageCount} print pages · {run.generatedImageCount} image actions · saved {new Date(run.updatedAt).toLocaleString()}</p></div>
                {(run.status === "complete" || runFailed) && <Button variant="outline" size="sm" onClick={resetForNewPlan}>Start another kit</Button>}
              </div>
              <Progress value={progress} aria-label="Approved image progress" />
              <p className="text-xs text-muted-foreground">{approvedCount} of {run.generatedImageCount} images explicitly approved ({progress}%). Every approval is required before the next image or final assembly.</p>
              {restored && <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm">Saved Nail Mode run restored from private storage.</div>}
              {canForkMainShapeRevision && <div className="space-y-3 rounded-xl border-2 border-primary/40 bg-primary/5 p-4">
                <div><p className="font-semibold">Revise Main shape from the supplied rose reference</p><p className="mt-1 text-xs text-muted-foreground">This creates a separate private run, copies the approved history through antique-ivory Base color, and leaves the existing run and its later images unchanged. Detail and Top coat will be pending in the new run.</p></div>
                <div className="rounded-lg border border-border/70 bg-background/70 p-3"><p className="text-sm font-semibold">Up-front estimate: {usd(revisionEstimate.estimatedImageOutputCostUsd)} for one Main shape image</p><p className="mt-1 text-xs text-muted-foreground">Approx. {revisionEstimate.outputTokensEstimate.toLocaleString()} image-output tokens. Reference-image and text-input token costs are excluded; this estimate includes no retry.</p></div>
                <div className="space-y-2"><Label htmlFor="main-shape-rose-reference">Rose reference image</Label><Input id="main-shape-rose-reference" type="file" accept="image/jpeg,image/png,image/webp" onChange={event => { setRevisionReferenceFile(event.target.files?.[0] ?? null); setError(""); }} disabled={isForkingRevision || isGenerating} /><p className="text-xs text-muted-foreground">JPEG, PNG, or WebP · up to 4 MB. The selected image is kept in the private Nail Mode bucket and is never exposed as a public image URL.</p>{revisionReferenceFile && <p className="text-xs">Selected: {revisionReferenceFile.name} · {(revisionReferenceFile.size / 1024).toFixed(0)} KB</p>}</div>
                <Button variant="outline" onClick={() => void forkMainShapeRevision()} disabled={!revisionReferenceFile || isForkingRevision || isGenerating || !canForkMainShapeRevision}>{isForkingRevision ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <WandSparkles className="mr-2 h-4 w-4" />}{isForkingRevision ? "Saving private fork…" : "Create fork (no image generated)"}</Button>
              </div>}
              {run.revision?.kind === "main-shape-rose-reference" && <div className="space-y-2 rounded-xl border-2 border-primary/40 bg-primary/5 p-4">
                <p className="font-semibold">Main shape revision fork · one image at a time</p><p className="text-xs text-muted-foreground">Original run {run.revision.sourceRunId} remains unchanged. Only task 24, Main shape, is the next generation. Detail and Top coat remain ungenerated until the Main shape is reviewed and approved.</p>
                <p className="text-sm font-medium">Up-front estimate: {usd(revisionEstimate.estimatedImageOutputCostUsd)} image-output cost; reference-image and text-input token costs are excluded. No retry is included.</p>
                <div className="rounded-lg bg-background/70 p-3 text-xs whitespace-pre-wrap"><span className="font-semibold">Approved revision prompt: </span>{run.revision.prompt}</div>
              </div>}
              {activePreview && (
                <div className="space-y-3 rounded-xl border-2 border-primary/30 bg-primary/5 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-semibold">{activePreview.status === "generating" && activePreview.id === "line-spider" ? "Spider simplification retry in progress" : activePreview.reviewApproved ? "Last approved image" : "Review this image before continuing"}</p><p className="text-sm">{activePreview.title}</p><p className="text-xs text-muted-foreground">{describeTask(activePreview.taskKind)} · {activePreview.attempts}/{NAIL_MODE_MAX_TASK_ATTEMPTS} attempts</p></div><a className="inline-flex items-center gap-1 text-xs text-primary underline" href={activePreview.imageUrl} target="_blank" rel="noreferrer"><FileImage className="h-3.5 w-3.5" />Open source image</a></div>
                  {activePreview.imageUrl && <img src={activePreview.imageUrl} alt={`Generated ${activePreview.title}`} className="mx-auto max-h-[420px] max-w-full rounded-lg border bg-white object-contain" />}
                  {run.status === "running" && activePreview.id === "line-spider" && activePreview.attempts === 2 && <p className="text-xs text-muted-foreground">Spider simplification retry is running. This remains the saved first-attempt preview until attempt 2 is saved.</p>}
                  {awaitingReview && <Button onClick={approveTask} disabled={isApprovingTask || isGenerating || run.status === "running"}>{isApprovingTask ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}{isApprovingTask ? "Saving approval…" : `Approve ${awaitingReview.title}`}</Button>}
                  {canRetrySpider && <div className="space-y-2 rounded-lg border border-primary/20 bg-background/70 p-3">
                    <p className="text-xs text-muted-foreground">One revision is available for Spider task 18 only. It will edit the approved full-color Spider source at task 8; no other image is requested.</p>
                    <p className="text-xs">Prompt: “{NAIL_MODE_SPIDER_LINE_ART_RETRY_INSTRUCTION}”</p>
                    <p className="text-xs text-muted-foreground">Estimated retry output-token reserve: {usd(spiderRetryOutputEstimate)}; excludes reference-image and text-input tokens. Returned usage is logged.</p>
                    <Button variant="outline" onClick={() => void retrySpiderLineArt()} disabled={isGenerating || isApprovingTask || run.status !== "ready"}>{isGenerating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <WandSparkles className="mr-2 h-4 w-4" />}{isGenerating ? "Retrying Spider line art…" : "Use one retry: simplify Spider"}</Button>
                  </div>}
                </div>
              )}
              <div className="space-y-2">
                {tasks.map((task, index) => (
                  <div key={task.id} className="flex items-start gap-3 rounded-lg border border-border/60 p-3">
                    <span className="mt-0.5 text-muted-foreground">{task.reviewApproved ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : task.status === "generating" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Circle className="h-4 w-4" />}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{index + 1}. {task.title}</span><span className="text-xs text-muted-foreground">{taskStatus(task)}{task.status !== "complete" ? ` · ${task.attempts}/${NAIL_MODE_MAX_TASK_ATTEMPTS} attempts` : ""}</span></div>
                      <p className="mt-1 text-xs text-muted-foreground">{describeTask(task.taskKind)}{task.taskKind === "line-design" ? " · generated by editing its paired color source" : ""}</p>
                      {task.error && <p className="mt-1 text-xs text-destructive">{task.error}</p>}
                      {task.imageUrl && <a className="mt-1 inline-flex items-center gap-1 text-xs text-primary underline" href={task.imageUrl} target="_blank" rel="noreferrer"><FileImage className="h-3 w-3" />View private image</a>}
                      {task.usage.length > 0 && <p className="mt-1 text-[11px] text-muted-foreground">Logged image usage: {task.usage.reduce((sum, item) => sum + item.imageInputTokens, 0).toLocaleString()} image-input · {task.usage.reduce((sum, item) => sum + item.textInputTokens, 0).toLocaleString()} text-input · {task.usage.reduce((sum, item) => sum + item.imageOutputTokens, 0).toLocaleString()} image-output tokens · {usd(task.usage.reduce((sum, item) => sum + item.estimatedCostUsd, 0))}</p>}
                    </div>
                  </div>
                ))}
              </div>
              {run.status === "complete" && run.pdfUrl ? (
                <div className="space-y-3 rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-4">
                  <p className="font-medium text-emerald-700 dark:text-emerald-300">The ten-page pilot kit is assembled.</p>
                  <a href={run.pdfUrl} className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"><Download className="h-4 w-4" />Download private PDF</a>
                  <div className="grid gap-2 sm:grid-cols-2">{run.pageAssets.map(asset => <a key={asset.pageNumber} href={asset.pngUrl} target="_blank" rel="noreferrer" className="truncate text-xs text-primary underline">Page {asset.pageNumber}: {asset.title} PNG</a>)}</div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {run.status === "stopped" ? <Button variant="outline" onClick={resumeRun}><Play className="mr-2 h-4 w-4" />Resume saved run</Button> : allTasksApproved ? <Button onClick={finalize} disabled={isFinalizing || isGenerating}>{isFinalizing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}{isFinalizing ? "Composing pages…" : "Assemble approved kit"}</Button> : <Button onClick={() => void generateNext()} disabled={!canGenerate || isApprovingTask || isFinalizing}>{isGenerating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : nextTask?.attempts ? <Play className="mr-2 h-4 w-4" /> : <Play className="mr-2 h-4 w-4" />}{isGenerating ? "Generating one image…" : nextTask?.attempts ? `Retry once: ${nextTask.title}` : nextTask ? `Generate next image: ${nextTask.title}` : "All images complete"}</Button>}
                  {run.status !== "stopped" && !["complete", "failed"].includes(run.status) && <Button variant="outline" onClick={stopRun} disabled={isStopping}><Square className="mr-2 h-4 w-4" />{isStopping ? "Stopping…" : "STOP"}</Button>}
                  {runFailed && <p className="self-center text-sm text-destructive">The run stopped after its permitted retry. No later images will be generated.</p>}
                </div>
              )}
              {run.errorMessage && <p className="text-sm text-destructive">{run.errorMessage}</p>}
            </div>
          ) : (
            <>
              {restored && <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">A saved run was restored above.</div>}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2"><Label htmlFor="nail-product-name">Pilot name</Label><Input id="nail-product-name" value={productName} maxLength={80} onChange={event => { const value = event.target.value; setProductName(value); if (plan) editPlan(current => ({ ...current, productName: value })); }} disabled={planLocked} /></div>
                <div className="space-y-2"><Label htmlFor="nail-hero-design">Hero motif for the five-step page</Label><Select value={heroDesignId} onValueChange={value => { setHeroDesignId(value); if (plan) editPlan(current => ({ ...current, heroDesignId: value as NailModePlan["heroDesignId"] })); }} disabled={planLocked}><SelectTrigger id="nail-hero-design"><SelectValue placeholder="Choose a motif" /></SelectTrigger><SelectContent>{NAIL_MODE_DESIGNS.map(design => <SelectItem key={design.id} value={design.id}>{design.name}</SelectItem>)}</SelectContent></Select></div>
              </div>
              <div className="space-y-2"><Label htmlFor="nail-look-description">Style and set description</Label><Textarea id="nail-look-description" value={lookDescription} maxLength={1000} rows={3} onChange={event => { const value = event.target.value; setLookDescription(value); if (plan) editPlan(current => ({ ...current, lookDescription: value })); }} disabled={planLocked} /><p className="text-xs text-muted-foreground">Hard rules stay fixed: one bold icon per nail, one gothic style lock, no scenes or fine detail, and clear at 12 mm.</p></div>
              <div className="flex flex-wrap gap-2"><Button onClick={buildPlan} disabled={isPlanning || !productName.trim() || !lookDescription.trim()}>{isPlanning ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}{plan ? "Rebuild plan" : "Build plan"}</Button>{plan && <Button variant="outline" onClick={() => { setPlan(null); setEstimate(null); setMessage(""); }}>Clear plan</Button>}</div>
              {plan && (
                <>
                  <div className="rounded-xl border-2 border-primary/40 bg-primary/5 p-4">
                    <div className="flex items-center gap-2 text-sm font-semibold"><Sparkles className="h-4 w-4 text-primary" />Up-front image estimate for the full pilot</div>
                    <div className="mt-3 grid gap-3 sm:grid-cols-3"><div><p className="text-xs text-muted-foreground">First attempts</p><p className="text-xl font-semibold">{usd(priceEstimate?.estimatedImageOutputCostUsd ?? 0)}</p></div><div><p className="text-xs text-muted-foreground">One-retry reserve</p><p className="text-xl font-semibold">{usd(priceEstimate?.estimatedRetryReserveUsd ?? 0)}</p></div><div><p className="text-xs text-muted-foreground">Maximum output estimate</p><p className="text-xl font-semibold">{usd(priceEstimate?.maximumEstimatedImageOutputCostUsd ?? 0)}</p></div></div>
                    <p className="mt-3 text-xs text-muted-foreground">{priceEstimate?.generatedImages} individual image actions · up to {priceEstimate?.maximumImageAttemptsWithOneRetryPerImage} image requests · {priceEstimate?.productPages} assembled print pages. Returned token usage is logged for each successful image response.</p>
                    <p className="mt-2 rounded-md bg-background/70 p-2 text-xs text-amber-700 dark:text-amber-300">Output-token estimate only. It excludes reference-image input tokens for the ten outline edits and five later-step references, text-input tokens, planning, and page assembly; the retry reserve is for one retry per image.</p>
                  </div>
                  <div className="space-y-3 rounded-xl border border-border/70 p-4"><h3 className="font-semibold">Style lock</h3><p className="text-xs text-muted-foreground">Manor gothic · ink black, oxblood, deep plum, and antique ivory · consistent bold outline. Each icon is generated as its own source, then composed into the sheet with 16 mm, 12 mm, and 9 mm options. The line-art version is edited from the exact matching full-color source image to preserve the silhouette and spacing.</p></div>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">Ten motif plan</h3><span className="text-xs text-muted-foreground">Review names and prompts</span></div>
                    {plan.designs.map((design, index) => <div key={design.id} className="grid gap-2 rounded-xl border border-border/70 p-3 sm:grid-cols-[minmax(120px,0.65fr)_minmax(0,1.35fr)]"><Input aria-label={`Motif ${index + 1} name`} value={design.name} maxLength={50} disabled={planLocked} onChange={event => editPlan(current => ({ ...current, designs: current.designs.map(item => item.id === design.id ? { ...item, name: event.target.value } : item) }))} /><Input aria-label={`Motif ${index + 1} prompt`} value={design.prompt} maxLength={180} disabled={planLocked} onChange={event => editPlan(current => ({ ...current, designs: current.designs.map(item => item.id === design.id ? { ...item, prompt: event.target.value } : item) }))} /></div>)}
                  </div>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">Five-step hero nail</h3><span className="text-xs text-muted-foreground">Required order stays locked</span></div>
                    {plan.steps.map((step, index) => <div key={step.id} className="space-y-2 rounded-xl border border-border/70 p-3"><div className="flex items-center gap-2"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold">{index + 1}</span><Input aria-label={`${step.title} step title`} value={step.title} maxLength={50} disabled={planLocked} onChange={event => editPlan(current => ({ ...current, steps: current.steps.map(item => item.id === step.id ? { ...item, title: event.target.value } : item) }))} /></div><Input aria-label={`${step.title} user instruction`} value={step.instruction} maxLength={120} disabled={planLocked} onChange={event => editPlan(current => ({ ...current, steps: current.steps.map(item => item.id === step.id ? { ...item, instruction: event.target.value } : item) }))} /><Textarea aria-label={`${step.title} image-layer instruction`} value={step.layerPrompt} maxLength={400} rows={2} disabled={planLocked} onChange={event => editPlan(current => ({ ...current, steps: current.steps.map(item => item.id === step.id ? { ...item, layerPrompt: event.target.value } : item) }))} /></div>)}
                  </div>
                  <div className="space-y-3 rounded-xl border border-primary/40 bg-primary/5 p-4"><p className="text-sm font-semibold">Approval gate</p><p className="text-xs text-muted-foreground">Ten motif sources, their ten matched outline edits, one cover, and five step images make 26 separate actions. Saving this plan starts none of them. After each image, review and explicitly approve it before the next Generate button is unlocked. STOP prevents later image actions; every source, page, and PDF remains in private storage.</p><Button onClick={approvePlan} disabled={isApprovingPlan || isGenerating}>{isApprovingPlan ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}{isApprovingPlan ? "Saving approved plan…" : "Approve plan & save run"}</Button></div>
                </>
              )}
            </>
          )}
          {(message || error) && <div aria-live="polite" className={`rounded-lg p-3 text-sm ${error ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground"}`}>{error || message}</div>}
        </CardContent>
      </Card>
      <Card className="border-border/50 bg-card">
        <CardHeader><CardTitle>Manor Nails No. 1</CardTitle><CardDescription>Boro Manor · $4.99 pilot kit</CardDescription></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <div className="rounded-xl border border-border/70 p-4"><p className="font-semibold">Kit contents</p><ol className="mt-2 list-inside list-decimal space-y-1 text-xs text-muted-foreground"><li>Cover with finished gothic nails on an adult hand</li><li>Paper-specific print and application instructions</li><li>One dense full-color sheet: ten motifs, three sizes each</li><li>Matching line-art sheet for tracing or filling with polish</li><li>Five hero-nail pages: base coat, base color, main shape, detail, top coat</li><li>Ten-outline blank nail practice chart</li></ol></div>
          <div className="rounded-xl border border-border/70 p-4"><p className="font-semibold">Paper instructions in every kit</p><p className="mt-2 text-xs text-muted-foreground">Waterslide: print, seal inkjet sheets with clear coat spray and let dry fully before cutting or soaking, cut close, apply, dry, and seal with top coat. Clear sticker: print on compatible clear sticker paper, cut, apply, smooth, and seal with compatible top coat. Generic paper/product types only; no brands.</p></div>
          <div className="grid gap-3 sm:grid-cols-2"><div className="rounded-xl border border-border/70 p-4"><p className="text-xs text-muted-foreground">Design scale</p><p className="mt-1 font-medium">16 / 12 / 9 mm</p><p className="text-xs text-muted-foreground">12 mm is the review target for readability.</p></div><div className="rounded-xl border border-border/70 p-4"><p className="text-xs text-muted-foreground">Storage & control</p><p className="mt-1 font-medium">Private from day one</p><p className="text-xs text-muted-foreground">One image at a time · explicit image approval · STOP.</p></div></div>
          <div className="space-y-2 rounded-xl border border-border/70 p-4 text-xs text-muted-foreground"><p>Assembly uses a dedicated private bucket and a server-only run table. No image is sent until the plan is approved and an individual Generate action is clicked.</p><p>Iggy reviews all ten motifs at actual 12 mm size, confirms the set-wide palette/line weight, and checks the assembled PDF page by page before any listing. Lee makes the final kit and listing decision.</p></div>
        </CardContent>
      </Card>
    </div>
  );
}
