export const NAIL_MODE_DESIGN_COUNT = 10;
export const NAIL_MODE_STEP_COUNT = 5;
export const NAIL_MODE_MAX_TASK_ATTEMPTS = 2;
export const NAIL_MODE_SPIDER_LINE_ART_RETRY_INSTRUCTION = "Remove decorative scrollwork from the spider’s body; keep a bold, recognizable spider outline with eight short, thick legs, clear at 12 mm.";
export const NAIL_MODE_MAX_REFERENCE_BYTES = 4 * 1024 * 1024;
export const NAIL_MODE_MAIN_SHAPE_REVISION_INSTRUCTION = "Match the supplied rose reference: add one centered red/oxblood rose with plum accents and ivory highlights inside the flower and leaves; preserve the antique-ivory base, add no marks outside the rose, and no top-coat gloss.";
export const NAIL_MODE_ROSE_REVISION_DETAIL_INSTRUCTION = "Preserve the approved antique-ivory nail and the existing red/oxblood rose with deep-plum accents and ivory highlights. Add only very subtle internal details to the existing rose petals and leaves, using only the red/oxblood, deep-plum, and antique-ivory palette already present. Keep every new mark inside the existing flower or leaf shapes; add nothing on the nail outside the design or on the background. Preserve the silhouette and composition. Add no surrounding marks, extra motifs, new colors, shine, gloss, reflections, or top coat.";
export const NAIL_MODE_IMAGE_TIMEOUT_MS = 180_000;
export const NAIL_MODE_PDF_MAX_BYTES = 20 * 1024 * 1024;
export const NAIL_MODE_IMAGE_OUTPUT_PRICE_USD_PER_MILLION_TOKENS = 30;
export const NAIL_MODE_IMAGE_INPUT_PRICE_USD_PER_MILLION_TOKENS = 8;
export const NAIL_MODE_TEXT_INPUT_PRICE_USD_PER_MILLION_TOKENS = 5;
export const NAIL_MODE_API_IMAGE_SIZE = "1024x1024" as const;
export const NAIL_MODE_COVER_IMAGE_SIZE = "1024x1536" as const;
export const NAIL_MODE_PAGE_SIZE_PRESET = "8.5x11-portrait" as const;
export const NAIL_MODE_PRINT_WIDTH = 2550;
export const NAIL_MODE_PRINT_HEIGHT = 3300;
export const NAIL_MODE_PRODUCT_PAGE_COUNT = 10;
export const NAIL_MODE_GENERATED_IMAGE_COUNT = 1 + NAIL_MODE_DESIGN_COUNT * 2 + NAIL_MODE_STEP_COUNT;
export const NAIL_MODE_STYLE_LOCK =
  "Manor gothic decal art; consistent bold black outlines; flat, high-contrast fills in ink black, oxblood, deep plum, and antique ivory; one centered icon per nail; simple silhouette language; no scenes, gradients, tiny marks, lettering, logos, or watermarks. Every shape must remain clear when printed at 12 mm wide.";

export const NAIL_MODE_DESIGNS = [
  { id: "rose", name: "Gothic rose", prompt: "one compact rose bloom with a simple thorned stem" },
  { id: "skull", name: "Little skull", prompt: "one friendly miniature skull with large clear eye sockets and no tiny teeth" },
  { id: "moon", name: "Crescent moon", prompt: "one crescent moon with a single bold star nestled inside" },
  { id: "bat", name: "Bat", prompt: "one simple symmetrical bat silhouette with broad readable wings" },
  { id: "heart", name: "Gothic heart", prompt: "one solid heart with two short thorn accents, kept large and simple" },
  { id: "star", name: "Five-point star", prompt: "one bold five-point star with a clean dark outline" },
  { id: "spider", name: "Spider", prompt: "one round-bodied spider with eight short, thick legs; no web scene" },
  { id: "moth", name: "Moth", prompt: "one front-facing moth with broad, simple wings and two large markings" },
  { id: "key", name: "Antique key", prompt: "one short antique key with a large round bow and a simple tooth" },
  { id: "candle", name: "Candle", prompt: "one short candle with a large flame and two simple wax drips" },
] as const;

export const NAIL_MODE_STAGES = [
  {
    id: "base-coat",
    title: "Base coat",
    instruction: "Brush on a thin base coat and let it dry.",
    layerPrompt: "Show one clean natural nail with only a thin, clear base coat. No color, motif, decorative detail, or glossy top-coat shine.",
  },
  {
    id: "base-color",
    title: "Base color",
    instruction: "Apply the chosen base color in an even coat.",
    layerPrompt: "Add only the selected flat base color over the nail. Preserve the nail shape and base coat. Do not add an icon, details, or top-coat shine.",
  },
  {
    id: "main-shape",
    title: "Main shape",
    instruction: "Place the main icon in the center of the nail.",
    layerPrompt: "Add only the single main icon silhouette shown by the supplied matching decal reference. Keep it bold, centered, and readable at nail scale. Do not add accent details or top-coat shine.",
  },
  {
    id: "detail",
    title: "Detail",
    instruction: "Add the few bold accent marks shown in the approved design.",
    layerPrompt: "Add only the approved design's small, bold accent marks. Preserve the base color and main silhouette exactly. Do not add shine, new colors, extra motifs, or top coat.",
  },
  {
    id: "top-coat",
    title: "Top coat",
    instruction: "Seal the design with clear top coat and let it dry.",
    layerPrompt: "Add only a thin, clear top-coat finish with restrained surface reflections. Preserve the exact existing color, motif, and accents. Add no new design marks or colors.",
  },
] as const;

export type NailModeDesignId = (typeof NAIL_MODE_DESIGNS)[number]["id"];
export type NailModeStageId = (typeof NAIL_MODE_STAGES)[number]["id"];
export type NailModeStatus = "ready" | "running" | "stopped" | "failed" | "complete";
export type NailModeTaskStatus = "pending" | "generating" | "complete" | "failed";
export type NailModeTaskKind = "cover" | "color-design" | "line-design" | "step";

export interface NailModePlanDesign {
  id: NailModeDesignId;
  name: string;
  prompt: string;
}
export interface NailModePlanStep {
  id: NailModeStageId;
  title: string;
  instruction: string;
  layerPrompt: string;
}
export interface NailModePlan {
  productName: string;
  lookDescription: string;
  styleLock: typeof NAIL_MODE_STYLE_LOCK;
  designs: NailModePlanDesign[];
  heroDesignId: NailModeDesignId;
  steps: NailModePlanStep[];
  productPageCount: typeof NAIL_MODE_PRODUCT_PAGE_COUNT;
  generatedImageCount: typeof NAIL_MODE_GENERATED_IMAGE_COUNT;
}
export interface NailModeCostEstimate {
  productPages: number;
  designMotifs: number;
  generatedImages: number;
  imageAttemptsAtBaseEstimate: number;
  maximumImageAttemptsWithOneRetryPerImage: number;
  firstAttemptOutputTokensPerImage: number;
  retryOutputTokensPerImage: number;
  estimatedImageOutputCostUsd: number;
  estimatedRetryReserveUsd: number;
  maximumEstimatedImageOutputCostUsd: number;
  estimateScope: string;
}
export interface NailModeSingleImageEstimate {
  imageActions: 1;
  outputTokensEstimate: number;
  estimatedImageOutputCostUsd: number;
  estimateScope: string;
}
export interface NailModeUsageRecord {
  model: string;
  imageInputTokens: number;
  textInputTokens: number;
  imageOutputTokens: number;
  estimatedCostUsd: number;
  recordedAt: string;
}
export interface NailModeTaskState {
  id: string;
  taskKind: NailModeTaskKind;
  pageNumber: number;
  title: string;
  designId?: NailModeDesignId;
  stageId?: NailModeStageId;
  attempts: number;
  status: NailModeTaskStatus;
  reviewApproved: boolean;
  imageUrl?: string;
  sourceVersion?: number;
  error?: string;
  usage: NailModeUsageRecord[];
}
export interface NailModeRunRevision {
  kind: "main-shape-rose-reference";
  sourceRunId: string;
  referenceMimeType: "image/jpeg" | "image/png" | "image/webp";
  prompt: string;
  createdAt: string;
}
export interface NailModePageAsset {
  pageNumber: number;
  title: string;
  filename: string;
  pngUrl: string;
}
export interface NailModeRunState {
  version: 1;
  id: string;
  plan: NailModePlan;
  status: NailModeStatus;
  productPageCount: number;
  generatedImageCount: number;
  tasks: NailModeTaskState[];
  revision?: NailModeRunRevision;
  pageAssets: NailModePageAsset[];
  pdfUrl: string | null;
  filename: string;
  approvedAt: string;
  createdAt: string;
  updatedAt: string;
  errorMessage: string | null;
}

const DEFAULT_STEPS: NailModePlanStep[] = NAIL_MODE_STAGES.map(stage => ({ ...stage }));

export function buildDefaultNailModePlan(
  productName = "Manor Nails No. 1",
  lookDescription = "A gothic manor manicure set of bold, simple motifs: rose, skull, crescent moon, bat, heart, star, spider, moth, antique key, and candle. Keep every icon clean and legible on a 12 mm nail.",
  heroDesignId: NailModeDesignId = "rose",
): NailModePlan {
  return validateNailModePlan({
    productName,
    lookDescription,
    styleLock: NAIL_MODE_STYLE_LOCK,
    designs: NAIL_MODE_DESIGNS.map(design => ({ ...design })),
    heroDesignId,
    steps: DEFAULT_STEPS.map(step => ({ ...step })),
    productPageCount: NAIL_MODE_PRODUCT_PAGE_COUNT,
    generatedImageCount: NAIL_MODE_GENERATED_IMAGE_COUNT,
  });
}

export function validateNailModePlan(value: unknown): NailModePlan {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The Nail Mode plan is missing or invalid.");
  const plan = value as Partial<NailModePlan>;
  const productName = normalizeText(plan.productName, "Product name", 80);
  const lookDescription = normalizeText(plan.lookDescription, "Look description", 1_000);
  if (plan.styleLock !== NAIL_MODE_STYLE_LOCK) throw new Error("The Nail Mode style lock is fixed for the pilot.");
  if (plan.productPageCount !== NAIL_MODE_PRODUCT_PAGE_COUNT || plan.generatedImageCount !== NAIL_MODE_GENERATED_IMAGE_COUNT) {
    throw new Error("The Nail Mode pilot must contain its cover, instructions, two design sheets, five steps, and practice chart.");
  }
  if (!Array.isArray(plan.designs) || plan.designs.length !== NAIL_MODE_DESIGN_COUNT) {
    throw new Error(`The plan must contain exactly ${NAIL_MODE_DESIGN_COUNT} nail motifs.`);
  }
  const designById = new Map(NAIL_MODE_DESIGNS.map(design => [design.id, design]));
  const seenDesigns = new Set<string>();
  const designs = plan.designs.map((design, index): NailModePlanDesign => {
    if (!design || typeof design !== "object") throw new Error(`Nail motif ${index + 1} is invalid.`);
    const base = designById.get(design.id as NailModeDesignId);
    if (!base) throw new Error(`Nail motif ${index + 1} uses an unsupported style-lock motif.`);
    if (seenDesigns.has(base.id)) throw new Error(`The ${base.id} motif appears more than once.`);
    seenDesigns.add(base.id);
    return {
      id: base.id,
      name: normalizeText(design.name, `Nail motif ${index + 1} name`, 50),
      prompt: normalizeText(design.prompt, `Nail motif ${index + 1} description`, 180),
    };
  });
  if (seenDesigns.size !== NAIL_MODE_DESIGN_COUNT) throw new Error("Every style-locked motif must appear exactly once.");
  if (typeof plan.heroDesignId !== "string" || !designById.has(plan.heroDesignId as NailModeDesignId)) {
    throw new Error("Choose one of the ten style-locked motifs for the step-by-step hero nail.");
  }
  if (!Array.isArray(plan.steps) || plan.steps.length !== NAIL_MODE_STEP_COUNT) throw new Error("The plan must contain exactly five ordered nail steps.");
  const steps = plan.steps.map((step, index): NailModePlanStep => {
    const stage = NAIL_MODE_STAGES[index];
    if (!step || typeof step !== "object" || step.id !== stage.id) {
      throw new Error(`Step ${index + 1} must remain in the required ${stage.title.toLowerCase()} order.`);
    }
    return {
      id: stage.id,
      title: normalizeText(step.title, `Step ${index + 1} title`, 50),
      instruction: normalizeText(step.instruction, `Step ${index + 1} instruction`, 120),
      layerPrompt: normalizeText(step.layerPrompt, `Step ${index + 1} image instruction`, 400),
    };
  });
  return {
    productName,
    lookDescription,
    styleLock: NAIL_MODE_STYLE_LOCK,
    designs,
    heroDesignId: plan.heroDesignId as NailModeDesignId,
    steps,
    productPageCount: NAIL_MODE_PRODUCT_PAGE_COUNT,
    generatedImageCount: NAIL_MODE_GENERATED_IMAGE_COUNT,
  };
}

export function estimateNailModeCost(images = NAIL_MODE_GENERATED_IMAGE_COUNT): NailModeCostEstimate {
  const firstAttemptOutputTokensPerImage = 1_569;
  const retryOutputTokensPerImage = 6_273;
  const rate = NAIL_MODE_IMAGE_OUTPUT_PRICE_USD_PER_MILLION_TOKENS;
  const estimatedImageOutputCostUsd = images * firstAttemptOutputTokensPerImage * rate / 1_000_000;
  const estimatedRetryReserveUsd = images * retryOutputTokensPerImage * rate / 1_000_000;
  return {
    productPages: NAIL_MODE_PRODUCT_PAGE_COUNT,
    designMotifs: NAIL_MODE_DESIGN_COUNT,
    generatedImages: images,
    imageAttemptsAtBaseEstimate: images,
    maximumImageAttemptsWithOneRetryPerImage: images * NAIL_MODE_MAX_TASK_ATTEMPTS,
    firstAttemptOutputTokensPerImage,
    retryOutputTokensPerImage,
    estimatedImageOutputCostUsd,
    estimatedRetryReserveUsd,
    maximumEstimatedImageOutputCostUsd: estimatedImageOutputCostUsd + estimatedRetryReserveUsd,
    estimateScope: "Approximate image-output-token estimate for 26 image actions: one cover, ten color motifs, ten outline edits using their matching color sources, and five nail-step images. Reference-image input tokens for ten outline edits and five later-step references, text-input tokens, planning, and PDF composition are excluded; returned API usage is logged per image action.",
  };
}

export function estimateNailModeMainShapeRevision(): NailModeSingleImageEstimate {
  const estimate = estimateNailModeCost(1);
  return {
    imageActions: 1,
    outputTokensEstimate: estimate.firstAttemptOutputTokensPerImage,
    estimatedImageOutputCostUsd: estimate.estimatedImageOutputCostUsd,
    estimateScope: "Approximate image-output-token estimate for exactly one Main shape revision. Reference-image and text-input token costs are excluded; no retry is included.",
  };
}

export function buildNailModeCoverPrompt(plan: NailModePlan): string {
  const designs = plan.designs.map(design => `${design.name} (${design.prompt})`).join("; ");
  return `Create a polished gothic beauty-editorial cover photograph for the printable nail-art kit “${plan.productName}”. Show a tasteful adult hand with exactly five fingers and five short natural nail beds, wearing a finished manicure inspired by these ten motifs: ${designs}. A hand cannot display all ten motifs at once; show a coherent selection on the visible nails. Theme lock: ${plan.styleLock} Overall concept: ${plan.lookDescription}. Elegant manor-inspired dark styling, realistic anatomy, clear nail surfaces, restrained pale stone backdrop. No text, letters, numbers, logos, product brands, watermarks, extra fingers, or scenes inside the nail motifs.`;
}

export function buildNailModeColorDesignPrompt(plan: NailModePlan, designIndex: number): string {
  const design = plan.designs[designIndex];
  if (!design) throw new Error("Nail motif index is outside the approved plan.");
  return `Create one isolated printable nail decal icon for the “${plan.productName}” gothic set. This item only: ${design.prompt}. NAME: ${design.name}. STYLE LOCK: ${plan.styleLock} Use the shared palette and matching bold black outline weight. Center a single motif on a clean pure-white square background with generous white margin. Flat, crisp, simple shapes only; no nail/finger, no second icon, no surrounding scene, no gradients, no tiny marks, no texture, no shadow, no text, letters, number, logo, watermark, or border. Must remain instantly readable when reduced to 12 mm wide.`;
}

export function buildNailModeLineArtPrompt(plan: NailModePlan, designIndex: number, simplifySpiderBody = false): string {
  const design = plan.designs[designIndex];
  if (!design) throw new Error("Nail motif index is outside the approved plan.");
  if (simplifySpiderBody && design.id !== "spider") throw new Error("The scrollwork simplification prompt is only available for the Spider motif.");
  if (simplifySpiderBody) {
    return `Transform the supplied matching full-color Spider source image into a line-art coloring decal for “${plan.productName}”. Keep the same centered, recognizable spider outline, scale, angle, proportions, and eight short, thick legs. ${NAIL_MODE_SPIDER_LINE_ART_RETRY_INSTRUCTION} Remove only the decorative scrollwork from the body, replacing it with a simple rounded body; this requested simplification overrides preserving that decorative detail. Convert the design to clean, bold black outlines on pure white. Remove all color fills and gray shading, leaving large enclosed white areas. Keep lines clear when printed at 12 mm wide. Do not add a web, texture, extra details, other motifs, text, labels, letters, numbers, logos, or watermarks.`;
  }
  return `Transform the supplied matching full-color source image into its line-art coloring-decal version for “${plan.productName}”. Convert this exact ${design.name} icon (${design.prompt}) into clean, bold black outlines on pure white. Preserve the source silhouette, scale, angle, spacing, proportions, and every design mark exactly; this is a monochrome rendering of the same source, not a redesign. Remove all color fills and gray shading; leave large enclosed white areas that the buyer can trace or fill with nail polish. Keep the shared line weight thick enough to print clearly at 12 mm wide. Do not add or remove any element, add texture, make a scene, or add text, labels, letters, numbers, logos, or watermarks.`;
}

export function buildNailModeStepPrompt(plan: NailModePlan, stepIndex: number): string {
  const step = plan.steps[stepIndex];
  if (!step) throw new Error("Step index is outside the approved Nail Mode plan.");
  const futureSteps = plan.steps.slice(stepIndex + 1).map(item => item.title.toLowerCase());
  const hardExclusions = futureSteps.length
    ? `HARD EXCLUSIONS — not applied yet: ${futureSteps.join("; ")}. Do not show any part of these future layers.`
    : "HARD EXCLUSIONS — all layers are already present; add no new motif, color, accent, or decoration.";
  const referenceInstruction = stepIndex === 0
    ? "Use a single clean natural fingernail as the starting surface; this is the first stage."
    : stepIndex === 2
      ? "Use the first supplied image as the exact previous nail state and the second supplied image as the matching approved hero motif; place only that motif."
      : "Use the supplied image as the exact previous nail state; preserve its shape, base color, motif, and existing details. Change only the current step.";
  return `Create one clear printable tutorial illustration of a single fingernail in the “${plan.productName}” kit. STYLE LOCK: ${NAIL_MODE_STYLE_LOCK} HERO MOTIF: ${plan.designs.find(design => design.id === plan.heroDesignId)?.name ?? "approved motif"}. ${referenceInstruction} CURRENT STEP ONLY — ${step.title}: ${step.layerPrompt} ${hardExclusions} The full kit concept is: ${plan.lookDescription}. Do not jump ahead or infer later layers from the overall concept. Keep one nail, same camera angle and framing, plain white background, no hands, text, labels, numbering, logos, or watermark.`;
}

export function buildNailModeRoseRevisionDetailPrompt(plan: NailModePlan): string {
  const stepIndex = plan.steps.findIndex(step => step.id === "detail");
  if (stepIndex !== 3) throw new Error("The rose revision Detail prompt requires the approved Detail stage.");
  const steps = plan.steps.map((step, index) => index === stepIndex
    ? { ...step, layerPrompt: NAIL_MODE_ROSE_REVISION_DETAIL_INSTRUCTION }
    : step);
  return buildNailModeStepPrompt({ ...plan, steps }, stepIndex);
}

export function buildNailModeMainShapeRevisionPrompt(plan: NailModePlan): string {
  return `Edit the first supplied image, the approved antique-ivory base-color nail. Preserve its exact nail shape, proportions, camera angle, framing, plain background, and flat antique-ivory base. Use the second supplied image only as a visual reference for the rose's shape and color placement. Add exactly one simple, centered rose icon to this single nail: a bold red/oxblood rose with restrained deep-plum accents and antique-ivory highlights inside the flower and leaves. Keep every added mark fully inside the rose design; put no marks elsewhere on the nail or background. Keep the composition simple and readable at 12 mm. Add no other motif. Do not add a top coat, gloss, shine, reflections, texture, lettering, labels, logos, or watermark. Do not change the base color. Product: ${plan.productName}. Style: ${NAIL_MODE_STYLE_LOCK}`;
}

function normalizeText(value: unknown, label: string, maximum: number): string {
  if (typeof value !== "string") throw new Error(`${label} is required.`);
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) throw new Error(`${label} is required.`);
  if (normalized.length > maximum) throw new Error(`${label} must be ${maximum} characters or fewer.`);
  return normalized;
}
