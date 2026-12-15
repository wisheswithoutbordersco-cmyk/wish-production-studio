import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildProcessStepReferenceList,
  buildReferenceImageInstructions,
  buildScriptoriumFallbackPrompt,
  buildScriptoriumImageEditFormData,
  buildScriptoriumUserPrompt,
  normalizeQuickCreateOptions,
  SCRIPTORIUM_IMAGE_MODEL,
  summarizeQuickCreateImageUsage,
  type QuickCreateOptions,
  type QuickCreateReferenceImage,
} from "./generators/quickCreate";

const quickCreateUi = readFileSync(
  fileURLToPath(
    new URL("../client/src/pages/QuickCreateGenerator.tsx", import.meta.url)
  ),
  "utf8"
);

function reference(
  number: number,
  data = "AQID",
  stepDescription = `Step ${number} instruction`
): QuickCreateReferenceImage {
  return {
    data,
    mimeType: "image/jpeg",
    role: "overall",
    stepDescription,
  };
}

function options(
  referenceImages: QuickCreateReferenceImage[],
  overrides: Partial<QuickCreateOptions> = {}
): QuickCreateOptions {
  return {
    customPrompt: "Create an ordered warehouse process diagram",
    pageCount: 5,
    referenceImages,
    referenceMappingMode: "process-steps",
    ...overrides,
  };
}

describe("Quick Create size preset normalization", () => {
  it("accepts the Square UI id and normalizes it to the canonical server preset", () => {
    expect(quickCreateUi).toContain(
      '{ id: "10x10-square", label: "Square (10×10)"'
    );
    const normalized = normalizeQuickCreateOptions(
      options([reference(1)], { sizePreset: "10x10-square" })
    );
    expect(normalized.sizePreset).toBe("square");
  });
});

describe("Quick Create ten-image ordered process references", () => {
  it("accepts each active count from one through ten and forces one diagram page", () => {
    for (let count = 1; count <= 10; count++) {
      const normalized = normalizeQuickCreateOptions(
        options(
          Array.from({ length: count }, (_, index) => reference(index + 1))
        )
      );
      expect(normalized.referenceImages).toHaveLength(count);
      expect(normalized.pageCount).toBe(1);
      expect(normalized.referenceMappingMode).toBe("process-steps");
    }
  });

  it.each([11, 12])(
    "rejects %i references beyond the ten-image limit",
    count => {
      expect(() =>
        normalizeQuickCreateOptions(
          options(
            Array.from({ length: count }, (_, index) => reference(index + 1))
          )
        )
      ).toThrow("Use no more than 10 reference images");
    }
  );

  it("requires at least one photo and a step description for every process photo", () => {
    expect(() => normalizeQuickCreateOptions(options([]))).toThrow(
      "Process-step mode requires at least one reference photo"
    );
    expect(() =>
      normalizeQuickCreateOptions(options([reference(1, "AQID", "   ")]))
    ).toThrow("Process-step photo 1 requires a step description");
    expect(() =>
      normalizeQuickCreateOptions(
        options([reference(1, "AQID", "x".repeat(201))])
      )
    ).toThrow("step description must be 200 characters or fewer");
  });

  it("allows ten prepared photos within the 35 MiB aggregate cap", () => {
    const threeMiB = Buffer.alloc(3 * 1024 * 1024).toString("base64");
    const normalized = normalizeQuickCreateOptions(
      options(
        Array.from({ length: 10 }, (_, index) => reference(index + 1, threeMiB))
      )
    );
    expect(normalized.referenceImages).toHaveLength(10);
  });

  it("rejects aggregate data above 35 MiB while retaining the five MiB per-file cap", () => {
    const fourMiB = Buffer.alloc(4 * 1024 * 1024).toString("base64");
    expect(() =>
      normalizeQuickCreateOptions(
        options(
          Array.from({ length: 10 }, (_, index) => reference(index + 1, fourMiB))
        )
      )
    ).toThrow("Reference images together must be 35 MiB or smaller");
  });

  it("numbers each description against its corresponding photo in both planner and edit prompts", () => {
    const references = [
      reference(1, "AQID", "Scan the receiving barcode"),
      reference(2, "BAUG", "Confirm the pallet identifier"),
      reference(3, "BwgJ", "Move the pallet to the marked lane"),
    ];
    const mapping = buildProcessStepReferenceList(references);
    expect(mapping).toContain('Photo 1 → Step 1: "Scan the receiving barcode"');
    expect(mapping).toContain(
      'Photo 2 → Step 2: "Confirm the pallet identifier"'
    );
    expect(mapping).toContain(
      'Photo 3 → Step 3: "Move the pallet to the marked lane"'
    );

    const plannerPrompt = buildScriptoriumUserPrompt({
      prompt: "Create a process diagram",
      pageIndex: 0,
      totalPages: 1,
      branding: "none",
      referenceMappingMode: "process-steps",
      referenceImages: references,
    });
    expect(plannerPrompt).toContain(
      "never omit, duplicate, merge, swap, or invent steps"
    );
    expect(plannerPrompt).toContain("Photo 2 → Step 2");

    const fallbackPrompt = buildScriptoriumFallbackPrompt({
      prompt: "Create a process diagram",
      pageIndex: 0,
      totalPages: 1,
      branding: "none",
      referenceMappingMode: "process-steps",
      referenceImages: references,
    });
    expect(fallbackPrompt).toContain("Photo 3 → Step 3");

    const form = buildScriptoriumImageEditFormData(
      "Create one ordered process diagram.",
      references,
      SCRIPTORIUM_IMAGE_MODEL,
      "1024x1536",
      "process-steps"
    );
    expect(form.get("prompt")).toContain(
      "Photo N is authoritative only for Step N"
    );
    expect(form.get("prompt")).toContain("barcode values");
    const files = form.getAll("image[]") as File[];
    expect(files.map(file => file.name)).toEqual([
      "reference-1.jpg",
      "reference-2.jpg",
      "reference-3.jpg",
    ]);
  });

  it("attaches all eight accepted references to the same image-edit request", () => {
    const references = Array.from({ length: 8 }, (_, index) =>
      reference(index + 1)
    );
    const form = buildScriptoriumImageEditFormData(
      "Create one ordered process diagram.",
      references,
      SCRIPTORIUM_IMAGE_MODEL,
      "1024x1536",
      "process-steps"
    );
    const files = form.getAll("image[]") as File[];

    expect(form.get("prompt")).toContain('Photo 8 → Step 8: "Step 8 instruction"');
    expect(files).toHaveLength(8);
    expect(files.map(file => file.name)).toEqual(
      Array.from({ length: 8 }, (_, index) => `reference-${index + 1}.jpg`)
    );
  });

  it("maps OpenAI usage to the private per-job token summary", () => {
    expect(
      summarizeQuickCreateImageUsage(SCRIPTORIUM_IMAGE_MODEL, 8, {
        input_tokens: 1400,
        input_tokens_details: { image_tokens: 1024, text_tokens: 376 },
        output_tokens: 500,
        output_tokens_details: { image_tokens: 480, text_tokens: 20 },
      })
    ).toEqual({
      model: SCRIPTORIUM_IMAGE_MODEL,
      referenceCount: 8,
      inputTokens: 1400,
      inputTextTokens: 376,
      inputImageTokens: 1024,
      outputTokens: 500,
      outputTextTokens: 20,
      outputImageTokens: 480,
    });
  });

  it("keeps the existing general-reference mode and role guidance unchanged by default", () => {
    const normalized = normalizeQuickCreateOptions({
      customPrompt: "Create a character page",
      pageCount: 5,
      referenceImages: [reference(1)],
    });
    expect(normalized.referenceMappingMode).toBe("guidance");
    expect(normalized.pageCount).toBe(5);

    const prompt = buildReferenceImageInstructions([
      { ...reference(1), role: "face-identity" },
    ]);
    expect(prompt).toContain("face/person identity reference");
    expect(prompt).not.toContain("ORDERED PROCESS-STEP PHOTO MAPPING");
  });

  it("keeps process diagrams out of generic reference-enhancement routing", () => {
    const normalized = normalizeQuickCreateOptions(
      options([reference(1)], { customPrompt: "Polish this picture up." })
    );
    expect(normalized.referenceEnhancement).toBe(false);
    expect(normalized.prompt).toBe("Polish this picture up.");
  });

  it("requires full-color output for numbered process steps", () => {
    expect(() =>
      normalizeQuickCreateOptions(
        options([reference(1)], { outputStyle: "coloring" })
      )
    ).toThrow("Process-step mode requires full-color output");
  });

  it("retains mobile-first layout and 44px keyboard/touch move and remove controls", () => {
    expect(quickCreateUi).toContain("const MAX_REFERENCE_IMAGES = 10;");
    expect(quickCreateUi).toContain(
      "{referenceImages.length}/{MAX_REFERENCE_IMAGES}"
    );
    expect(quickCreateUi).toContain(
      'className="grid grid-cols-1 lg:grid-cols-2 gap-6"'
    );
    expect(quickCreateUi).toContain("grid-cols-[3.5rem_minmax(0,1fr)_3rem]");
    expect(quickCreateUi).toContain('className="h-11 w-11 shrink-0"');
    expect(quickCreateUi).toContain(
      "aria-label={`Move Photo ${index + 1} earlier`}"
    );
    expect(quickCreateUi).toContain(
      "aria-label={`Move Photo ${index + 1} later`}"
    );
    expect(quickCreateUi).toContain("aria-label={`Remove Photo ${index + 1}`}");
    expect(quickCreateUi).toContain('aria-live="polite"');
  });
});
