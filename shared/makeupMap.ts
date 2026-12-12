export const MAKEUP_MAP_MAX_STEPS = 8;
export const MAKEUP_MAP_MAX_TASK_ATTEMPTS = 2;
export const MAKEUP_MAP_MAX_REFERENCE_BYTES = 4 * 1024 * 1024;
export const MAKEUP_MAP_IMAGE_TIMEOUT_MS = 180_000;
export const MAKEUP_MAP_PDF_MAX_BYTES = 20 * 1024 * 1024;
export const MAKEUP_MAP_IMAGE_OUTPUT_PRICE_USD_PER_MILLION_TOKENS = 30;
export const MAKEUP_MAP_IMAGE_INPUT_PRICE_USD_PER_MILLION_TOKENS = 8;
export const MAKEUP_MAP_TEXT_INPUT_PRICE_USD_PER_MILLION_TOKENS = 5;
export const MAKEUP_MAP_PAGE_SIZE_PRESET = "8.5x11-portrait" as const;
export const MAKEUP_MAP_API_IMAGE_SIZE = "1088x1408" as const;
export const MAKEUP_MAP_PRINT_WIDTH = 2550;
export const MAKEUP_MAP_PRINT_HEIGHT = 3300;
export const MAKEUP_MAP_PRODUCT_PAGE_COUNT = MAKEUP_MAP_MAX_STEPS + 3;
export const MAKEUP_MAP_GENERATED_IMAGE_COUNT = MAKEUP_MAP_MAX_STEPS + 1;
export const MAKEUP_MAP_DEFAULT_STYLE_LOCK =
  "full-color editorial face chart, same adult face and exact front-facing angle, clean white background, polished professional makeup tutorial art, no text, no logos";
export const MAKEUP_MAP_MODEL_LOCK =
  "One original, fictional, non-identifiable adult model; front-facing head-and-shoulders portrait, eyes open and looking straight ahead, neutral expression, hair pulled away from the face, consistent facial features and proportions, clean white background. The face must not resemble any person in a reference photo.";

export const MAKEUP_MAP_STAGES = [
  {
    id: "skin-prep",
    title: "Skin Prep",
    instruction: "Cleanse and moisturize; let skin prep absorb before makeup.",
    layerPrompt:
      "Current change only: show clean, moisturized bare skin with a subtle hydrated finish. This is skincare prep, not makeup.",
  },
  {
    id: "base",
    title: "Base",
    instruction: "Apply the planned base evenly, keeping eye and lip edges crisp.",
    layerPrompt:
      "Current change only: apply the approved base evenly to facial skin, leaving the eyes and lips untouched. Preserve the exact face and framing.",
  },
  {
    id: "contour",
    title: "Contour & Shading",
    instruction: "Add the planned contour and shading without covering the base.",
    layerPrompt:
      "Current change only: add the approved contour and shading. Preserve the existing base and the same face and framing.",
  },
  {
    id: "eyes",
    title: "Eyes",
    instruction: "Build the planned eye design with clean, balanced edges.",
    layerPrompt:
      "Current change only: add the approved eye design, keeping both sides balanced. Preserve every prior layer.",
  },
  {
    id: "brows",
    title: "Brows",
    instruction: "Define the brows to complement the planned eye design.",
    layerPrompt:
      "Current change only: define the brows as specified for this step. Preserve the existing eye design and all earlier makeup.",
  },
  {
    id: "detail-paint",
    title: "Detail Paint",
    instruction: "Add the planned graphic details with controlled, crisp edges.",
    layerPrompt:
      "Current change only: add the face-paint details specified for this step. Keep them deliberate, balanced, and clean-edged; preserve every prior layer.",
  },
  {
    id: "lips",
    title: "Lips",
    instruction: "Outline and fill the lips in the planned shade.",
    layerPrompt:
      "Current change only: outline and fill the lips in the shade specified for this step. Keep the mouth shape and all prior makeup exactly as shown.",
  },
  {
    id: "setting",
    title: "Setting",
    instruction: "Set the look lightly without smudging the finished details.",
    layerPrompt:
      "Current change only: apply a subtle finished, set appearance; do not add new makeup, change colors, or disturb any existing layer.",
  },
] as const;

export type MakeupMapStageId = (typeof MAKEUP_MAP_STAGES)[number]["id"];
export type MakeupMapStatus =
  | "ready"
  | "running"
  | "stopped"
  | "failed"
  | "complete";
export type MakeupMapTaskStatus =
  | "pending"
  | "generating"
  | "replacing"
  | "complete"
  | "failed";

export interface MakeupMapPlanStep {
  id: MakeupMapStageId;
  title: string;
  instruction: string;
  layerPrompt: string;
}

export interface MakeupMapPlan {
  lookName: string;
  lookDescription: string;
  characterLockId: string | null;
  characterLockName: string;
  faceLock: typeof MAKEUP_MAP_MODEL_LOCK;
  styleLock: typeof MAKEUP_MAP_DEFAULT_STYLE_LOCK;
  steps: MakeupMapPlanStep[];
  productPageCount: typeof MAKEUP_MAP_PRODUCT_PAGE_COUNT;
  generatedImageCount: number;
}

export interface MakeupMapCostEstimate {
  productPages: number;
  generatedImages: number;
  imageAttemptsAtBaseEstimate: number;
  maximumImageAttemptsWithOneRetryPerImage: number;
  apiImageSize: typeof MAKEUP_MAP_API_IMAGE_SIZE;
  firstAttemptOutputTokensPerImage: number;
  retryOutputTokensPerImage: number;
  estimatedImageOutputCostUsd: number;
  estimatedRetryReserveUsd: number;
  maximumEstimatedImageOutputCostUsd: number;
  estimateScope: string;
}

export interface MakeupMapUsageRecord {
  model: string;
  imageInputTokens: number;
  textInputTokens: number;
  imageOutputTokens: number;
  estimatedCostUsd: number;
  recordedAt: string;
}

export interface MakeupMapTaskState {
  id: string;
  taskKind: "face-lock" | "step";
  stageId?: MakeupMapStageId;
  pageNumber: number;
  title: string;
  instruction?: string;
  isReusedCharacterLock?: boolean;
  attempts: number;
  status: MakeupMapTaskStatus;
  imageUrl?: string;
  sourceVersion?: number;
  error?: string;
  usage: MakeupMapUsageRecord[];
}

export interface MakeupMapPageAsset {
  pageNumber: number;
  title: string;
  filename: string;
  pngUrl: string;
}

export interface MakeupMapRunState {
  version: 1;
  id: string;
  characterLockId: string;
  characterLockName: string;
  plan: MakeupMapPlan;
  status: MakeupMapStatus;
  productPageCount: number;
  generatedImageCount: number;
  tasks: MakeupMapTaskState[];
  pageAssets: MakeupMapPageAsset[];
  pdfUrl: string | null;
  filename: string;
  referenceImagePath: string | null;
  approvedAt: string;
  createdAt: string;
  updatedAt: string;
  errorMessage: string | null;
}

const DEFAULT_STEPS: MakeupMapPlanStep[] = MAKEUP_MAP_STAGES.map(stage => ({
  id: stage.id,
  title: stage.title,
  instruction: stage.instruction,
  layerPrompt: stage.layerPrompt,
}));

const STEP_DEPENDENCIES: ReadonlyArray<readonly [MakeupMapStageId, MakeupMapStageId]> = [
  ["skin-prep", "base"],
  ["base", "contour"],
  ["contour", "eyes"],
  ["contour", "brows"],
  ["eyes", "detail-paint"],
  ["brows", "detail-paint"],
  ["detail-paint", "lips"],
  ["lips", "setting"],
];

const CLOWN_NO_1_BASE_LAYER_PROMPT =
  "Current change only: apply an even, opaque matte-white face-paint base over the entire face, including both eyelids and the full lip surface. Lips must be matte white like the rest of the face. Cover all facial skin so no skin tone shows; only natural irises and brows retain color. Add no other color, contour, shading, liner, or makeup.";

export function buildDefaultMakeupMapPlan(
  lookName: string,
  lookDescription = "",
  characterLockId: string | null = null,
  characterLockName = `${lookName} Model`
): MakeupMapPlan {
  return validateMakeupMapPlan({
    lookName,
    lookDescription,
    characterLockId,
    characterLockName,
    faceLock: MAKEUP_MAP_MODEL_LOCK,
    styleLock: MAKEUP_MAP_DEFAULT_STYLE_LOCK,
    steps: DEFAULT_STEPS,
    productPageCount: MAKEUP_MAP_PRODUCT_PAGE_COUNT,
    generatedImageCount: characterLockId ? MAKEUP_MAP_MAX_STEPS : MAKEUP_MAP_GENERATED_IMAGE_COUNT,
  });
}

export function buildClownNo1MakeupMapPlan(
  lookName = "Clown No. 1",
  lookDescription = "Harlequin diamond eye shapes, dripping black clown paint, a dramatic white face-paint base, cool charcoal shading, deep black lips, and a chain choker. Gothic clown-horror styling.",
  characterLockId: string | null = null,
  characterLockName = `${lookName} Model`
): MakeupMapPlan {
  const steps = DEFAULT_STEPS.map(step => ({ ...step }));
  const overrides: Partial<Record<MakeupMapStageId, Partial<MakeupMapPlanStep>>> = {
    "skin-prep": {
      instruction: "Prep clean skin; moisturize and let it absorb.",
      layerPrompt: "Current change only: show clean, moisturized bare skin with a subtle hydrated finish. Apply no makeup.",
    },
    base: {
      instruction: "Apply matte-white base over the entire face, including eyelids and lips.",
      layerPrompt: CLOWN_NO_1_BASE_LAYER_PROMPT,
    },
    contour: {
      instruction: "Shade cheek hollows and temples with cool charcoal.",
      layerPrompt: "Current change only: add cool charcoal contour and soft gray shading at cheek hollows and temples, leaving bright highlights. Keep the white base unchanged.",
    },
    eyes: {
      instruction: "Draw crisp black liner and balanced harlequin diamonds.",
      layerPrompt: "Current change only: add sharp black graphic liner and symmetrical harlequin diamond shapes around both eyes, aligned to the face. Preserve all prior layers.",
    },
    brows: {
      instruction: "Define brows in black to frame the diamond eyes.",
      layerPrompt: "Current change only: add clean, defined black brows that frame the existing eye design. Preserve every prior makeup layer and the same face.",
    },
    "detail-paint": {
      instruction: "Add deliberate black paint drips and clown accents.",
      layerPrompt: "Current change only: add a few deliberate black paint drips beneath the eye/cheek design and small clown accents. Keep the pattern balanced and do not alter previous layers.",
    },
    lips: {
      instruction: "Outline lips cleanly; fill them solid black.",
      layerPrompt: "Current change only: add a crisp black lip outline and solid black fill. Keep the mouth shape and all prior makeup exactly as shown.",
    },
    setting: {
      instruction: "Set the design lightly without smudging the paint.",
      layerPrompt: "Current change only: lightly set the existing makeup without smudging or changing it. Add no new makeup, color, shapes, or accessories.",
    },
  };
  return validateMakeupMapPlan({
    lookName,
    lookDescription,
    characterLockId,
    characterLockName,
    faceLock: MAKEUP_MAP_MODEL_LOCK,
    styleLock: MAKEUP_MAP_DEFAULT_STYLE_LOCK,
    steps: steps.map(step => ({ ...step, ...overrides[step.id] })),
    productPageCount: MAKEUP_MAP_PRODUCT_PAGE_COUNT,
    generatedImageCount: characterLockId ? MAKEUP_MAP_MAX_STEPS : MAKEUP_MAP_GENERATED_IMAGE_COUNT,
  });
}

export function validateMakeupMapPlan(value: unknown): MakeupMapPlan {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The Makeup Map plan is missing or invalid.");
  }
  const plan = value as Partial<MakeupMapPlan>;
  const lookName = normalizeText(plan.lookName, "Look name", 80);
  const lookDescription = normalizeOptionalText(plan.lookDescription, 1_000);
  const characterLockId = plan.characterLockId === null || plan.characterLockId === undefined
    ? null
    : normalizeText(plan.characterLockId, "Character Lock ID", 80);
  const characterLockName = normalizeText(plan.characterLockName, "Character Lock name", 80);
  if (plan.faceLock !== MAKEUP_MAP_MODEL_LOCK) {
    throw new Error("The original adult model lock is fixed and cannot be changed.");
  }
  if (plan.styleLock !== MAKEUP_MAP_DEFAULT_STYLE_LOCK) {
    throw new Error("The Map Mode style lock is fixed and cannot be changed.");
  }
  if (
    plan.productPageCount !== MAKEUP_MAP_PRODUCT_PAGE_COUNT ||
    plan.generatedImageCount !== (characterLockId ? MAKEUP_MAP_MAX_STEPS : MAKEUP_MAP_GENERATED_IMAGE_COUNT)
  ) {
    throw new Error("The Makeup Map must include its cover, tools page, eight steps, and blank practice chart.");
  }
  if (!Array.isArray(plan.steps) || plan.steps.length !== MAKEUP_MAP_MAX_STEPS) {
    throw new Error(`The plan must contain exactly ${MAKEUP_MAP_MAX_STEPS} makeup steps.`);
  }
  const knownIds = new Set<string>(MAKEUP_MAP_STAGES.map(stage => stage.id));
  const seen = new Set<string>();
  const steps = plan.steps.map((step, index): MakeupMapPlanStep => {
    if (!step || typeof step !== "object") {
      throw new Error(`Step ${index + 1} is invalid.`);
    }
    if (typeof step.id !== "string" || !knownIds.has(step.id)) {
      throw new Error(`Step ${index + 1} has an unsupported makeup stage.`);
    }
    if (seen.has(step.id)) throw new Error(`The ${step.id} stage appears more than once.`);
    seen.add(step.id);
    return {
      id: step.id as MakeupMapStageId,
      title: normalizeText(step.title, `Step ${index + 1} name`, 70),
      instruction: normalizeText(step.instruction, `Step ${index + 1} instruction`, 100),
      layerPrompt: normalizeText(step.layerPrompt, `Step ${index + 1} layer`, 400),
    };
  });
  if (seen.size !== MAKEUP_MAP_MAX_STEPS) {
    throw new Error("Every required makeup stage must appear exactly once.");
  }
  const positions = new Map(steps.map((step, index) => [step.id, index]));
  for (const [before, after] of STEP_DEPENDENCIES) {
    if ((positions.get(before) ?? -1) >= (positions.get(after) ?? -1)) {
      throw new Error(`${titleFor(before)} must come before ${titleFor(after)}.`);
    }
  }
  return {
    lookName,
    lookDescription,
    characterLockId,
    characterLockName,
    faceLock: MAKEUP_MAP_MODEL_LOCK,
    styleLock: MAKEUP_MAP_DEFAULT_STYLE_LOCK,
    steps,
    productPageCount: MAKEUP_MAP_PRODUCT_PAGE_COUNT,
    generatedImageCount: characterLockId ? MAKEUP_MAP_MAX_STEPS : MAKEUP_MAP_GENERATED_IMAGE_COUNT,
  };
}

function titleFor(id: MakeupMapStageId): string {
  return MAKEUP_MAP_STAGES.find(stage => stage.id === id)?.title ?? id;
}

function normalizeText(value: unknown, label: string, maximum: number): string {
  if (typeof value !== "string") throw new Error(`${label} is required.`);
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) throw new Error(`${label} is required.`);
  if (normalized.length > maximum) {
    throw new Error(`${label} must be ${maximum} characters or fewer.`);
  }
  return normalized;
}

function normalizeOptionalText(value: unknown, maximum: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new Error("Look description must be text.");
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length > maximum) {
    throw new Error(`Look description must be ${maximum} characters or fewer.`);
  }
  return normalized;
}

export function estimateMakeupMapCost(images = MAKEUP_MAP_GENERATED_IMAGE_COUNT): MakeupMapCostEstimate {
  // OpenAI's official guide recommends using returned usage to measure actual
  // edit costs. These fixed token counts mirror the Studio's existing high-
  // quality 1088x1408 Book Mode estimate; image/text input charges are logged
  // from each response but excluded from this up-front output-only estimate.
  const firstAttemptOutputTokensPerImage = 1_569;
  const retryOutputTokensPerImage = 6_273;
  const rate = MAKEUP_MAP_IMAGE_OUTPUT_PRICE_USD_PER_MILLION_TOKENS;
  const estimatedImageOutputCostUsd =
    (images * firstAttemptOutputTokensPerImage * rate) / 1_000_000;
  const estimatedRetryReserveUsd =
    (images * retryOutputTokensPerImage * rate) / 1_000_000;
  return {
    productPages: MAKEUP_MAP_PRODUCT_PAGE_COUNT,
    generatedImages: images,
    imageAttemptsAtBaseEstimate: images,
    maximumImageAttemptsWithOneRetryPerImage: images * MAKEUP_MAP_MAX_TASK_ATTEMPTS,
    apiImageSize: MAKEUP_MAP_API_IMAGE_SIZE,
    firstAttemptOutputTokensPerImage,
    retryOutputTokensPerImage,
    estimatedImageOutputCostUsd,
    estimatedRetryReserveUsd,
    maximumEstimatedImageOutputCostUsd:
      estimatedImageOutputCostUsd + estimatedRetryReserveUsd,
    estimateScope:
      "Approximate image-output tokens only. Image-input and text-input tokens (including an optional reference photo) and plan-model tokens are excluded; actual usage is logged from each image response.",
  };
}

export function buildMakeupMapFaceLockPrompt(plan: MakeupMapPlan): string {
  return `Create one printable full-color face-chart image for the reusable Character Lock. MODEL LOCK: ${plan.faceLock} STYLE LOCK: ${plan.styleLock}. Keep the makeup-free face clearly visible and neutral for reuse across different looks and modes. Do not add accessories, face paint, contour, eyeliner, brow color, lip color, or any cosmetics. A look reference photo is inspiration only; never copy its person's likeness, face, age, hair, or identifying details. Do not add text, numbers, logos, brands, or a watermark.`;
}

export function buildMakeupMapStepPrompt(
  plan: MakeupMapPlan,
  stepIndex: number,
  hasStyleReference = false
): string {
  if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= plan.steps.length) {
    throw new Error("Step index is outside the approved Makeup Map plan.");
  }
  const step = plan.steps[stepIndex];
  const layerPrompt = step.id === "base" && plan.lookName.toLowerCase() === "clown no. 1"
    ? CLOWN_NO_1_BASE_LAYER_PROMPT
    : step.layerPrompt;
  const exclusionLabel: Record<MakeupMapStageId, string> = {
    "skin-prep": "skincare prep",
    base: "base makeup",
    contour: "contour and shading",
    eyes: "eye makeup",
    brows: "brow color",
    "detail-paint": "decorative face-paint details",
    lips: "lip color",
    setting: "setting products",
  };
  const futureLayers = plan.steps.slice(stepIndex + 1).map(future => exclusionLabel[future.id]);
  const hardExclusions = futureLayers.length
    ? `HARD EXCLUSIONS — not applied yet: ${futureLayers.join("; ")}. Do not add any part of these later layers, even if it appears in the overall look or a reference image.`
    : "HARD EXCLUSIONS — no makeup layers remain to be added. Add no new makeup or color and introduce no other makeup shapes.";
  const referenceInstruction = stepIndex === 0
    ? "The first image is the fixed face/angle anchor. If another image is supplied, use it only for the current step's limited makeup cues."
    : "The first image is the fixed face/angle anchor; the second is the immediately previous makeup state. Preserve every existing layer from it exactly. If a third image is supplied, use it only for the current step's limited makeup cues; ignore every other look element.";
  const styleInstruction = hasStyleReference
    ? "Use the style reference only to inform the current step's specified makeup layer. Never reproduce other makeup layers visible in it or copy the person's identity, face, hair, age, or identifying details."
    : "Do not infer or add any makeup from the overall look name or description; follow only the current-step instruction and hard exclusions.";
  const stylingConstant = /chain\s+choker/i.test(plan.lookDescription)
    ? "LOOK-SPECIFIC STYLING CONSTANT — NOT MAKEUP: Show one simple black chain choker below the jaw on every look-specific step page. Keep it identical across steps; it is not part of the current makeup change and must never appear in the reusable Character Lock."
    : "Do not add accessories; this look has no specified non-makeup styling constant.";
  return `Make one carefully controlled edit to the supplied original adult face chart for "${plan.lookName}". MODEL LOCK: ${plan.faceLock} STYLE LOCK: ${plan.styleLock}. ${referenceInstruction} Preserve the anchor face, expression, crop, head position, hair placement, lighting, and background. CURRENT STEP ONLY — ${step.title}: ${layerPrompt} ${hardExclusions} ${styleInstruction} ${stylingConstant} Keep the face and camera angle unchanged. Add no text, numbers, brands, logos, or watermark.`;
}
