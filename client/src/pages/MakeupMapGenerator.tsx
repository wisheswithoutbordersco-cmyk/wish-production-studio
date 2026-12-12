import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, CheckCircle2, Circle, Download, FileImage, Loader2, Pause, Play, RefreshCw, Sparkles, WandSparkles } from "lucide-react";
import {
  MAKEUP_MAP_MAX_TASK_ATTEMPTS,
  estimateMakeupMapCost,
  type MakeupMapCostEstimate,
  type MakeupMapPlan,
  type MakeupMapRunState,
} from "@shared/makeupMap";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const DRAFT_KEY = "wish-production-studio.makeup-map.draft.v1";
const RUN_KEY = "wish-production-studio.makeup-map.run-id.v1";
const DEFAULT_LOOK = "Clown No. 1";
const DEFAULT_DESCRIPTION = "Harlequin diamond eye shapes, dripping black clown paint, a dramatic white face-paint base, cool charcoal shading, deep black lips, and a chain choker. Gothic clown-horror styling.";
type CharacterLockBrief = { id: string; name: string; description: string; status: "ready"; createdAt: string; updatedAt: string };
type ApiEnvelope<T> = { plan?: MakeupMapPlan; estimate?: MakeupMapCostEstimate; run?: T; error?: string };
class MakeupMapApiError extends Error {
  constructor(message: string, readonly run?: MakeupMapRunState) {
    super(message);
    this.name = "MakeupMapApiError";
  }
}
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    throw new MakeupMapApiError(error instanceof Error ? error.message : "Network request failed.");
  }
  const body = (await response.json().catch(() => ({}))) as ApiEnvelope<T>;
  if (!response.ok) throw new MakeupMapApiError(body.error || `Request failed (${response.status}).`, body.run as MakeupMapRunState | undefined);
  return body as T;
}
function jsonPost(value: unknown): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) };
}
function usd(value: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 5, maximumFractionDigits: 5 }).format(value);
}
function store(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch { /* Server state remains resumable. */ }
}
function statusText(status: MakeupMapRunState["tasks"][number]["status"]): string {
  return status === "complete" ? "Complete" : status === "generating" ? "Generating" : status === "replacing" ? "Replacing" : status === "failed" ? "Failed" : "Not generated";
}
function fileDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("The reference photo could not be read."));
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("The reference photo could not be read."));
    reader.readAsDataURL(file);
  });
}
export default function MakeupMapGenerator() {
  const [lookName, setLookName] = useState(DEFAULT_LOOK);
  const [lookDescription, setLookDescription] = useState(DEFAULT_DESCRIPTION);
  const [characterLockId, setCharacterLockId] = useState<string | null>(null);
  const [characterLockName, setCharacterLockName] = useState(`${DEFAULT_LOOK} Model`);
  const [characterLocks, setCharacterLocks] = useState<CharacterLockBrief[]>([]);
  const [referenceFile, setReferenceFile] = useState<File | null>(null);
  const [referencePreview, setReferencePreview] = useState("");
  const [plan, setPlan] = useState<MakeupMapPlan | null>(null);
  const [estimate, setEstimate] = useState<MakeupMapCostEstimate | null>(null);
  const [run, setRun] = useState<MakeupMapRunState | null>(null);
  const [isPlanning, setIsPlanning] = useState(false);
  const [isApproving, setIsApproving] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [restored, setRestored] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const activeRef = useRef(false);

  const persistDraft = useCallback((nextPlan: MakeupMapPlan | null = plan) => {
    store(DRAFT_KEY, JSON.stringify({ lookName, lookDescription, characterLockId, characterLockName, plan: nextPlan }));
  }, [characterLockId, characterLockName, lookDescription, lookName, plan]);
  useEffect(() => { if (hydrated) persistDraft(); }, [hydrated, persistDraft]);
  useEffect(() => {
    let cancelled = false;
    void request<{ locks: CharacterLockBrief[] }>("/api/character-locks")
      .then(result => { if (!cancelled) setCharacterLocks(result.locks ?? []); })
      .catch(() => { /* The first run can create the private registry after Lee applies its migration. */ });
    try {
      const saved = window.localStorage.getItem(DRAFT_KEY);
      if (saved) {
        const draft = JSON.parse(saved) as { lookName?: string; lookDescription?: string; characterLockId?: string | null; characterLockName?: string; plan?: MakeupMapPlan | null };
        if (typeof draft.lookName === "string") setLookName(draft.lookName);
        if (typeof draft.lookDescription === "string") setLookDescription(draft.lookDescription);
        if (typeof draft.characterLockId === "string" || draft.characterLockId === null) setCharacterLockId(draft.characterLockId);
        if (typeof draft.characterLockName === "string") setCharacterLockName(draft.characterLockName);
        if (draft.plan && Array.isArray(draft.plan.steps)) setPlan(draft.plan);
      }
    } catch { /* A new plan can still be created. */ }
    setHydrated(true);
    const restore = async () => {
      let savedId = "";
      try { savedId = window.localStorage.getItem(RUN_KEY) || ""; } catch { /* Use latest-run fallback. */ }
      try {
        let restoredRun: MakeupMapRunState | undefined;
        if (savedId) {
          try {
            const result = await request<ApiEnvelope<MakeupMapRunState>>(`/api/makeup-map/runs/${encodeURIComponent(savedId)}`);
            restoredRun = result.run;
          } catch { restoredRun = undefined; }
        }
        if (!restoredRun) {
          const result = await request<ApiEnvelope<MakeupMapRunState>>("/api/makeup-map/runs/latest");
          restoredRun = result.run;
        }
        if (!cancelled && restoredRun) {
          setRun(restoredRun);
          setPlan(restoredRun.plan);
          setLookName(restoredRun.plan.lookName);
          setLookDescription(restoredRun.plan.lookDescription);
          setCharacterLockId(restoredRun.plan.characterLockId);
          setCharacterLockName(restoredRun.plan.characterLockName);
          setEstimate(estimateMakeupMapCost(restoredRun.generatedImageCount));
          store(RUN_KEY, restoredRun.id);
          setRestored(true);
        }
      } catch { /* First use, or the local migration is not applied yet. */ }
    };
    void restore();
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    if (!referenceFile) { setReferencePreview(""); return; }
    const url = URL.createObjectURL(referenceFile);
    setReferencePreview(url);
    return () => URL.revokeObjectURL(url);
  }, [referenceFile]);

  const buildPlan = async () => {
    setError(""); setMessage(""); setIsPlanning(true); setPlan(null); setEstimate(null);
    try {
      const result = await request<ApiEnvelope<MakeupMapPlan>>("/api/makeup-map/plan", jsonPost({ lookName, lookDescription, characterLockId, characterLockName, hasReferenceImage: Boolean(referenceFile) }));
      if (!result.plan || !result.estimate) throw new Error("The planner returned an incomplete plan.");
      setPlan(result.plan); setEstimate(result.estimate); setCharacterLockId(result.plan.characterLockId); setCharacterLockName(result.plan.characterLockName); persistDraft(result.plan);
      setMessage("Plan ready. Review and edit the steps below. No image-generation request has been made.");
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Could not build the plan."); }
    finally { setIsPlanning(false); }
  };
  const editPlan = (edit: (current: MakeupMapPlan) => MakeupMapPlan) => {
    setPlan(current => {
      if (!current) return current;
      const next = edit(current);
      persistDraft(next);
      return next;
    });
  };
  const approvePlan = async () => {
    if (!plan || !estimate || isApproving || run) return;
    setError(""); setMessage("Saving your approved plan. This step does not generate an image."); setIsApproving(true);
    try {
      const referenceImageData = referenceFile ? await fileDataUrl(referenceFile) : undefined;
      const result = await request<ApiEnvelope<MakeupMapRunState>>("/api/makeup-map/runs", jsonPost({ approved: true, plan, referenceImageData, referenceMimeType: referenceFile?.type }));
      if (!result.run) throw new Error("The approved plan was not saved.");
      setRun(result.run); store(RUN_KEY, result.run.id); setMessage("Approved plan saved. No images have been generated. Generate one page at a time when you are ready.");
    } catch (requestError) {
      if (requestError instanceof MakeupMapApiError && requestError.run) setRun(requestError.run);
      setError(requestError instanceof Error ? requestError.message : "Could not save the approved plan.");
    } finally { setIsApproving(false); }
  };
  const updateRun = (next: MakeupMapRunState) => { setRun(next); store(RUN_KEY, next.id); };
  const nextTaskIndex = run?.tasks.findIndex(task => task.status !== "complete") ?? -1;
  const nextTask = run && nextTaskIndex >= 0 ? run.tasks[nextTaskIndex] : null;
  const completedCount = run?.tasks.filter(task => task.status === "complete" && !task.isReusedCharacterLock).length ?? 0;
  const progress = run ? Math.round(completedCount / run.generatedImageCount * 100) : 0;
  const allTasksComplete = Boolean(run && completedCount === run.generatedImageCount);
  const latestCompletedStepIndex = run?.tasks.reduce(
    (latest, task, index) => task.taskKind === "step" && task.status === "complete" ? index : latest,
    -1
  ) ?? -1;
  const replacementCandidate = run && latestCompletedStepIndex >= 0 ? run.tasks[latestCompletedStepIndex] : null;
  const canReplaceLatestStep = Boolean(
    run?.status === "ready" &&
    replacementCandidate?.attempts === 1 &&
    run.tasks.slice(latestCompletedStepIndex + 1).every(task => task.status === "pending" && task.attempts === 0)
  );
  const tryGenerate = async (isResume = false) => {
    if (!run || activeRef.current || isGenerating) return;
    activeRef.current = true; setIsGenerating(true); setError(""); setMessage(isResume ? "Resuming the saved checklist…" : "Generating one approved page…");
    try {
      let current = run;
      if (isResume || current.status === "stopped") {
        const resumed = await request<ApiEnvelope<MakeupMapRunState>>(`/api/makeup-map/runs/${encodeURIComponent(current.id)}/resume`, { method: "POST" });
        if (!resumed.run) throw new Error("Could not resume the saved run.");
        current = resumed.run; updateRun(current);
        const recoveredReplacement = current.tasks.find(task =>
          task.status === "complete" && task.error?.startsWith("Replacement of ")
        );
        if (recoveredReplacement) {
          setMessage(`${recoveredReplacement.title} replacement was interrupted; its previous image remains active. Review it before generating the next page.`);
          return;
        }
      }
      const taskIndex = current.tasks.findIndex(task => task.status !== "complete");
      if (taskIndex < 0) { setMessage("All image pages are complete. Assemble the PDF and PNG set next."); return; }
      const task = current.tasks[taskIndex];
      if (task.status === "failed") { setError(task.error || "This page failed after its one retry."); return; }
      const taskNumber = taskIndex + 1;
      const generationOrdinal = current.tasks.slice(0, taskIndex).filter(item => !item.isReusedCharacterLock).length + 1;
      setMessage(`Generating ${task.title} (${generationOrdinal} of ${current.generatedImageCount})…`);
      const result = await request<ApiEnvelope<MakeupMapRunState>>(`/api/makeup-map/runs/${encodeURIComponent(current.id)}/tasks/${taskNumber}/attempt`, { method: "POST" });
      if (!result.run) throw new Error("The generation request returned no saved state.");
      updateRun(result.run);
      setMessage(`${task.title} saved. Review it before generating the next page.`);
    } catch (requestError) {
      if (requestError instanceof MakeupMapApiError && requestError.run) updateRun(requestError.run);
      setError(requestError instanceof Error ? requestError.message : "Image generation failed.");
    } finally { activeRef.current = false; setIsGenerating(false); }
  };
  const stopRun = async () => {
    if (!run) return;
    setError(""); setMessage("Saving the stop request…");
    try {
      const result = await request<ApiEnvelope<MakeupMapRunState>>(`/api/makeup-map/runs/${encodeURIComponent(run.id)}/stop`, { method: "POST" });
      if (result.run) updateRun(result.run);
      setMessage("Stopped. Completed pages remain saved; resume when ready.");
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Could not stop the run."); }
  };
  const replaceTask = async (taskNumber: number, title: string) => {
    if (!run || activeRef.current || isGenerating) return;
    activeRef.current = true; setIsGenerating(true); setError(""); setMessage(`Preparing a one-time replacement for ${title}…`);
    try {
      const result = await request<ApiEnvelope<MakeupMapRunState>>(
        `/api/makeup-map/runs/${encodeURIComponent(run.id)}/tasks/${taskNumber}/replace`,
        { method: "POST" }
      );
      if (!result.run) throw new Error("The replacement returned no saved state.");
      updateRun(result.run);
      setMessage(`${title} replaced. Review it before continuing to the next page.`);
    } catch (requestError) {
      if (requestError instanceof MakeupMapApiError && requestError.run) updateRun(requestError.run);
      setError(requestError instanceof Error ? requestError.message : "The page replacement failed.");
    } finally { activeRef.current = false; setIsGenerating(false); }
  };
  const finalize = async () => {
    if (!run || isFinalizing) return;
    setError(""); setIsFinalizing(true); setMessage("Assembling the 11-page PDF and individual PNGs…");
    try {
      const result = await request<ApiEnvelope<MakeupMapRunState>>(`/api/makeup-map/runs/${encodeURIComponent(run.id)}/finalize`, { method: "POST" });
      if (!result.run) throw new Error("The assembly returned no saved state.");
      updateRun(result.run); setMessage("Makeup Map complete. The PDF and all page PNGs are ready.");
    } catch (requestError) {
      if (requestError instanceof MakeupMapApiError && requestError.run) updateRun(requestError.run);
      setError(requestError instanceof Error ? requestError.message : "PDF assembly failed.");
    } finally { setIsFinalizing(false); }
  };
  const newMap = () => {
    setRun(null); setPlan(null); setEstimate(null); setReferenceFile(null); setError(""); setMessage("");
    setLookName(DEFAULT_LOOK); setLookDescription(DEFAULT_DESCRIPTION); setCharacterLockId(null); setCharacterLockName(`${DEFAULT_LOOK} Model`);
    try { window.localStorage.removeItem(RUN_KEY); } catch { /* Local draft reset still works. */ }
  };
  const currentEstimate = plan ? estimateMakeupMapCost(plan.generatedImageCount) : estimate;
  const pageList = useMemo(() => plan?.steps ?? [], [plan]);
  const planLocked = Boolean(run) || isApproving || isGenerating;

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
      <Card className="border-border/50 bg-card">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><WandSparkles className="h-5 w-5 text-primary" /> Makeup Map Mode</CardTitle>
          <CardDescription>Plan first, see the full estimate, then approve before any image generation. Each image is a separate action so the face and layers can be checked before moving on.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {run ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div><h3 className="text-lg font-semibold">{run.plan.lookName}</h3><p className="text-xs text-muted-foreground">{run.productPageCount} product pages · {run.generatedImageCount} image generations · saved {new Date(run.updatedAt).toLocaleString()}</p></div>
                <Button variant="outline" size="sm" onClick={newMap} disabled={isGenerating || isFinalizing}>Start a new map</Button>
              </div>
              <Progress value={progress} aria-label="Generation progress" />
              <p className="text-xs text-muted-foreground">{completedCount} of {run.generatedImageCount} image generations complete ({progress}%). Character Lock “{run.characterLockName}” anchors later edits; each step edit also uses the preceding makeup state.</p>
              <div className="space-y-2">
                {run.tasks.map((task, index) => (
                  <div key={task.id} className="flex items-start gap-3 rounded-lg border border-border/60 p-3">
                    <span className="mt-0.5 text-muted-foreground">{task.status === "complete" ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : task.status === "generating" || task.status === "replacing" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Circle className="h-4 w-4" />}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{index + 1}. {task.title}</span><span className="text-xs text-muted-foreground">{task.isReusedCharacterLock ? "Saved Character Lock" : `${statusText(task.status)} · ${task.attempts}/${MAKEUP_MAP_MAX_TASK_ATTEMPTS} attempts`}</span></div>
                      {task.instruction && <p className="mt-1 text-xs text-muted-foreground">{task.instruction}</p>}
                      {task.error && <p className="mt-1 text-xs text-destructive">{task.error}</p>}
                      {task.imageUrl && <a className="mt-2 inline-flex items-center gap-1 text-xs text-primary underline" href={task.imageUrl} target="_blank" rel="noreferrer"><FileImage className="h-3.5 w-3.5" />Open generated source image</a>}
                      {canReplaceLatestStep && index === latestCompletedStepIndex && task.taskKind === "step" && (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <Button variant="outline" size="sm" onClick={() => void replaceTask(index + 1, task.title)} disabled={isGenerating || isFinalizing}>
                            <RefreshCw className="mr-2 h-3.5 w-3.5" />Replace {task.title} once
                          </Button>
                          <span className="text-xs text-muted-foreground">Uses this page’s one remaining retry. The saved image stays active unless the replacement is stored successfully.</span>
                        </div>
                      )}
                      {task.usage.length > 0 && <p className="mt-1 text-[11px] text-muted-foreground">Logged usage: {task.usage.reduce((sum, usage) => sum + usage.imageInputTokens, 0).toLocaleString()} image-input · {task.usage.reduce((sum, usage) => sum + usage.textInputTokens, 0).toLocaleString()} text-input · {task.usage.reduce((sum, usage) => sum + usage.imageOutputTokens, 0).toLocaleString()} image-output tokens · {usd(task.usage.reduce((sum, usage) => sum + usage.estimatedCostUsd, 0))}</p>}
                    </div>
                  </div>
                ))}
              </div>
              {run.status === "complete" && run.pdfUrl ? (
                <div className="space-y-3 rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-4">
                  <p className="font-medium text-emerald-700 dark:text-emerald-300">The 11-page kit is assembled.</p>
                  <a href={run.pdfUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"><Download className="h-4 w-4" />Download PDF</a>
                  <div className="grid gap-2 sm:grid-cols-2">{run.pageAssets.map(asset => <a key={asset.pageNumber} href={asset.pngUrl} target="_blank" rel="noreferrer" className="truncate text-xs text-primary underline">Page {asset.pageNumber}: {asset.title} PNG</a>)}</div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {allTasksComplete ? <Button onClick={finalize} disabled={isFinalizing || isGenerating || run.status === "running"}>{isFinalizing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}{isFinalizing ? "Assembling…" : "Assemble PDF + page PNGs"}</Button> : <Button onClick={() => void tryGenerate(run.status === "stopped")} disabled={isGenerating || run.status === "running" || run.status === "failed" || nextTask?.status === "replacing" || !nextTask}>{isGenerating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : nextTask?.attempts ? <RefreshCw className="mr-2 h-4 w-4" /> : <Play className="mr-2 h-4 w-4" />}{nextTask?.status === "replacing" ? "Replacing this page…" : nextTask?.attempts ? "Retry this page once" : `Generate next page${nextTask ? `: ${nextTask.title}` : ""}`}</Button>}
                  {run.status !== "stopped" && run.status !== "failed" && <Button variant="outline" onClick={stopRun} disabled={isGenerating}><Pause className="mr-2 h-4 w-4" />Stop</Button>}
                  {run.status === "failed" && <p className="self-center text-sm text-destructive">Run stopped after the one retry. No later images were generated.</p>}
                </div>
              )}
              {run.errorMessage && <p className="text-sm text-destructive">{run.errorMessage}</p>}
            </div>
          ) : (
            <>
              {restored && <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">A saved run has been restored above.</div>}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2"><Label htmlFor="map-look-name">Look name</Label><Input id="map-look-name" value={lookName} maxLength={80} onChange={event => { const value = event.target.value; setLookName(value); if (!characterLockId && characterLockName === `${lookName} Model`) { setCharacterLockName(`${value} Model`); if (plan) editPlan(current => ({ ...current, characterLockName: `${value} Model` })); } if (plan) editPlan(current => ({ ...current, lookName: value })); }} disabled={planLocked} placeholder="Clown No. 1" /></div>
                <div className="space-y-2"><Label htmlFor="map-reference-photo">Look reference photo (optional)</Label><Input id="map-reference-photo" type="file" accept="image/png,image/jpeg,image/webp" onChange={event => { const file = event.target.files?.[0] ?? null; setReferenceFile(file); }} disabled={planLocked} /></div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2"><Label htmlFor="map-character-lock">Character Lock</Label><Select value={characterLockId ?? "new-model"} onValueChange={value => { if (value === "new-model") { const name = `${lookName} Model`; setCharacterLockId(null); setCharacterLockName(name); if (plan) editPlan(current => ({ ...current, characterLockId: null, characterLockName: name, generatedImageCount: 9 })); } else { const chosen = characterLocks.find(lock => lock.id === value); setCharacterLockId(value); if (chosen) { setCharacterLockName(chosen.name); if (plan) editPlan(current => ({ ...current, characterLockId: value, characterLockName: chosen.name, generatedImageCount: 8 })); } } }} disabled={planLocked}><SelectTrigger id="map-character-lock"><SelectValue placeholder="Choose a model lock" /></SelectTrigger><SelectContent><SelectItem value="new-model">Create and save a new original model</SelectItem>{characterLocks.map(lock => <SelectItem key={lock.id} value={lock.id}>{lock.name}</SelectItem>)}</SelectContent></Select><p className="text-xs text-muted-foreground">Private portrait anchor; reusable by later Makeup Maps.</p></div>
                <div className="space-y-2"><Label htmlFor="map-character-lock-name">Saved Character Lock name</Label><Input id="map-character-lock-name" value={characterLockName} maxLength={80} onChange={event => { const value = event.target.value; setCharacterLockName(value); if (plan) editPlan(current => ({ ...current, characterLockName: value })); }} disabled={planLocked || Boolean(characterLockId)} />{characterLockId && <p className="text-xs text-muted-foreground">Using the saved identity: {characterLockName}.</p>}</div>
              </div>
              {referencePreview && <div className="flex items-center gap-3 rounded-lg border border-border p-2"><img src={referencePreview} alt="Selected look reference preview" className="h-20 w-20 rounded-md object-cover" /><div className="min-w-0 text-xs"><p className="font-medium">Style inspiration only</p><p className="text-muted-foreground">The reference photo will not be used to copy the person's face or identity. It is stored privately and used only as a makeup-style reference during step edits.</p></div></div>}
              <div className="space-y-2"><Label htmlFor="map-look-description">Short look description</Label><Textarea id="map-look-description" value={lookDescription} maxLength={1000} onChange={event => { const value = event.target.value; setLookDescription(value); if (plan) editPlan(current => ({ ...current, lookDescription: value })); }} disabled={planLocked} rows={3} placeholder="Colors, shapes, face-paint details, and styling cues…" /><p className="text-xs text-muted-foreground">Add a description, a reference photo, or both. No image is generated while building or editing the plan.</p></div>
              <div className="flex flex-wrap gap-2"><Button onClick={buildPlan} disabled={isPlanning || (!lookDescription.trim() && !referenceFile)}>{isPlanning ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}{plan ? "Rebuild plan" : "Build plan"}</Button>{plan && <Button variant="outline" onClick={() => { setPlan(null); setEstimate(null); setMessage(""); }}>Clear plan</Button>}</div>
              {plan && (
                <>
                  <div className="rounded-xl border-2 border-primary/40 bg-primary/5 p-4">
                    <div className="flex items-center gap-2 text-sm font-semibold"><Sparkles className="h-4 w-4 text-primary" />Up-front image estimate</div>
                    <div className="mt-3 grid gap-3 sm:grid-cols-3"><div><p className="text-xs text-muted-foreground">Base estimate</p><p className="text-xl font-semibold">{usd(currentEstimate?.estimatedImageOutputCostUsd ?? 0)}</p></div><div><p className="text-xs text-muted-foreground">Retry reserve</p><p className="text-xl font-semibold">{usd(currentEstimate?.estimatedRetryReserveUsd ?? 0)}</p></div><div><p className="text-xs text-muted-foreground">Maximum estimate</p><p className="text-xl font-semibold">{usd(currentEstimate?.maximumEstimatedImageOutputCostUsd ?? 0)}</p></div></div>
                    <p className="mt-3 text-xs text-muted-foreground">{currentEstimate?.generatedImages} image tasks · up to {currentEstimate?.maximumImageAttemptsWithOneRetryPerImage} image requests · {currentEstimate?.apiImageSize} image output</p>
                    <p className="mt-2 rounded-md bg-background/70 p-2 text-xs font-medium text-amber-700 dark:text-amber-300">Output-token estimate only; image/text input tokens (including an uploaded look photo) are excluded, and planner tokens are not included. Actual token usage and estimated cost are logged from each image response.</p>
                  </div>
                  <div className="space-y-2 rounded-xl border border-border/70 p-4"><h3 className="font-semibold">Fixed continuity rules</h3><p className="text-xs text-muted-foreground">{plan.characterLockId ? `Reusing saved Character Lock: ${plan.characterLockName}.` : `Create and privately save a new Character Lock: ${plan.characterLockName}.`} The face anchor is passed to every edit; subsequent steps also use the previous makeup state. Reference photos guide style only, never identity. Review each page for drift before continuing.</p><p className="text-xs text-muted-foreground">Page set: full-color finished-look cover · generic tools/product-types page · 8 numbered step pages · blank practice face chart. PDF cap: 20 MB.</p></div>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">Editable step plan</h3><span className="text-xs text-muted-foreground">Move each stage up/down to reorder</span></div>
                    {pageList.map((step, index) => (
                      <div key={step.id} className="space-y-2 rounded-xl border border-border/70 p-3">
                        <div className="flex items-center gap-2"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold">{index + 1}</span><Input aria-label={`Step ${index + 1} name`} value={step.title} maxLength={70} disabled={planLocked} onChange={event => editPlan(current => ({ ...current, steps: current.steps.map((item, itemIndex) => itemIndex === index ? { ...item, title: event.target.value } : item) }))} /><div className="flex shrink-0 gap-1"><Button type="button" size="icon" variant="outline" aria-label={`Move ${step.title} up`} disabled={index === 0 || planLocked} onClick={() => editPlan(current => { const next = [...current.steps]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return { ...current, steps: next }; })}><ArrowUp className="h-4 w-4" /></Button><Button type="button" size="icon" variant="outline" aria-label={`Move ${step.title} down`} disabled={index === plan.steps.length - 1 || planLocked} onClick={() => editPlan(current => { const next = [...current.steps]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; return { ...current, steps: next }; })}><ArrowDown className="h-4 w-4" /></Button></div></div>
                        <Textarea aria-label={`Instruction for ${step.title}`} value={step.instruction} maxLength={100} rows={2} disabled={planLocked} onChange={event => editPlan(current => ({ ...current, steps: current.steps.map((item, itemIndex) => itemIndex === index ? { ...item, instruction: event.target.value } : item) }))} />
                        <Textarea aria-label={`Image layer details for ${step.title}`} value={step.layerPrompt} maxLength={400} rows={2} disabled={planLocked} onChange={event => editPlan(current => ({ ...current, steps: current.steps.map((item, itemIndex) => itemIndex === index ? { ...item, layerPrompt: event.target.value } : item) }))} />
                      </div>
                    ))}
                  </div>
                  <div className="rounded-xl border border-primary/40 bg-primary/5 p-4"><p className="text-sm font-semibold">Approval gate</p><p className="mt-1 text-xs text-muted-foreground">Saving the approved plan creates the resumable run but does not request an image. After it is saved, each page needs a separate Generate click; review it before continuing.</p><Button className="mt-3" onClick={approvePlan} disabled={isApproving || isGenerating}>{isApproving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}{isApproving ? "Saving approved plan…" : "Approve plan & save run"}</Button></div>
                </>
              )}
            </>
          )}
          {(message || error) && <div aria-live="polite" className={`rounded-lg p-3 text-sm ${error ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground"}`}>{error || message}</div>}
        </CardContent>
      </Card>
      <Card className="border-border/50 bg-card">
        <CardHeader><CardTitle>Clown No. 1 pilot</CardTitle><CardDescription>Boro Manor · a new look in the Makeup Map series</CardDescription></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <div className="rounded-xl border border-border/70 p-4"><p className="font-semibold">Look brief</p><p className="mt-1 text-muted-foreground">Harlequin diamonds, dripping clown paint, a white base, cool charcoal shading, deep black lips, and a chain choker.</p></div>
          <div className="grid gap-3 sm:grid-cols-2"><div className="rounded-xl border border-border/70 p-4"><p className="text-xs text-muted-foreground">Product price target</p><p className="mt-1 text-lg font-semibold">$4.99</p><p className="text-xs text-muted-foreground">Matches Boro Manor Makeup Map No. 1.</p></div><div className="rounded-xl border border-border/70 p-4"><p className="text-xs text-muted-foreground">Image approach</p><p className="mt-1 font-medium">{characterLockId ? "8 generated images" : "9 generated images"}</p><p className="text-xs text-muted-foreground">{characterLockId ? "Reuse saved anchor + 8 incremental edits." : "1 original face lock + 8 incremental edits."}</p></div></div>
          <div className="rounded-xl border border-border/70 p-4"><p className="font-semibold">Page sequence</p><ol className="mt-2 list-inside list-decimal space-y-1 text-xs text-muted-foreground"><li>Finished-look cover</li><li>Generic tools and product types</li><li>Eight step-by-step face charts</li><li>Blank practice face chart</li></ol><p className="mt-3 text-xs text-muted-foreground">The generated face-lock chart and previous makeup state are passed into later edits for consistency. The generated PDF uses compressed full-page images and is checked against the 20 MB cap.</p></div>
          <div className="text-xs text-muted-foreground"><p>Before listing, Iggy checks practical step order, page consistency, and the final listing copy. Lee makes the final call on the pilot kit.</p><p className="mt-2">This screen does not deploy the Studio or publish a listing.</p></div>
        </CardContent>
      </Card>
    </div>
  );
}
