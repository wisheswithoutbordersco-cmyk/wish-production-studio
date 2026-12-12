import { describe, expect, it } from "vitest";
import {
  buildClownNo1MakeupMapPlan,
  buildMakeupMapFaceLockPrompt,
  buildMakeupMapStepPrompt,
  estimateMakeupMapCost,
  validateMakeupMapPlan,
} from "../shared/makeupMap";

describe("Makeup Map plan and Character Lock contracts", () => {
  it("builds the 11-page Clown No. 1 pilot in the requested order", () => {
    const plan = buildClownNo1MakeupMapPlan();
    expect(plan.productPageCount).toBe(11);
    expect(plan.generatedImageCount).toBe(9);
    expect(plan.steps.map(step => step.title)).toEqual([
      "Skin Prep",
      "Base",
      "Contour & Shading",
      "Eyes",
      "Brows",
      "Detail Paint",
      "Lips",
      "Setting",
    ]);
    expect(plan.steps.every(step => step.instruction.length <= 100)).toBe(true);
  });

  it("reduces the plan to eight generated images when a saved Character Lock is reused", () => {
    const plan = buildClownNo1MakeupMapPlan("Clown No. 1", undefined, "lock_123", "Original Clown Model");
    expect(plan.generatedImageCount).toBe(8);
    expect(validateMakeupMapPlan(plan).generatedImageCount).toBe(8);
    expect(estimateMakeupMapCost(plan.generatedImageCount)).toMatchObject({
      generatedImages: 8,
      maximumImageAttemptsWithOneRetryPerImage: 16,
    });
  });

  it("estimates nine new-model images and explicitly excludes input-token charges", () => {
    const estimate = estimateMakeupMapCost();
    expect(estimate).toMatchObject({
      productPages: 11,
      generatedImages: 9,
      imageAttemptsAtBaseEstimate: 9,
      maximumImageAttemptsWithOneRetryPerImage: 18,
      estimatedImageOutputCostUsd: 0.42363,
      estimatedRetryReserveUsd: 1.69371,
      maximumEstimatedImageOutputCostUsd: 2.11734,
    });
    expect(estimate.estimateScope.toLowerCase()).toContain("image-input and text-input tokens");
    expect(estimate.estimateScope.toLowerCase()).toContain("plan-model tokens");
  });

  it("keeps the reusable character anchor neutral", () => {
    const plan = buildClownNo1MakeupMapPlan();
    const anchor = buildMakeupMapFaceLockPrompt(plan);
    expect(anchor).toContain("neutral for reuse across different looks and modes");
    expect(anchor).not.toMatch(/chain choker/i);
  });

  it("keeps the choker as a non-makeup constant on look-specific step pages only", () => {
    const plan = buildClownNo1MakeupMapPlan();
    const prompts = plan.steps.map((_, index) => buildMakeupMapStepPrompt(plan, index));
    const stylingConstant = "LOOK-SPECIFIC STYLING CONSTANT — NOT MAKEUP: Show one simple black chain choker below the jaw on every look-specific step page";

    expect(buildMakeupMapFaceLockPrompt(plan)).not.toMatch(/chain choker/i);
    expect(plan.steps.every(step => !/chain choker/i.test(step.layerPrompt))).toBe(true);
    for (const prompt of prompts) expect(prompt).toContain(stylingConstant);
    expect(plan.steps[1].layerPrompt).toContain("even, opaque matte-white face-paint base over the entire face");
    expect(plan.steps[1].layerPrompt).toContain("including both eyelids and the full lip surface");
    expect(plan.steps[1].layerPrompt).toContain("Lips must be matte white like the rest of the face");
    expect(plan.steps[1].layerPrompt).toContain("Cover all facial skin so no skin tone shows");
    expect(plan.steps[1].layerPrompt).toContain("only natural irises and brows retain color");
    expect(plan.steps[1].layerPrompt).toContain("Add no other color, contour, shading, liner, or makeup");
    expect(plan.steps[1].layerPrompt).not.toMatch(/chain choker/i);
  });

  it("keeps every Clown No. 1 generation prompt scoped to one step and hard-excludes later layers", () => {
    const plan = buildClownNo1MakeupMapPlan();
    const prompts = plan.steps.map((_, index) => buildMakeupMapStepPrompt(plan, index));
    expect(prompts).toHaveLength(8);
    for (const [index, prompt] of prompts.entries()) {
      expect(prompt).toContain(`CURRENT STEP ONLY — ${plan.steps[index].title}`);
      expect(prompt).toContain("HARD EXCLUSIONS");
      expect(prompt).not.toContain(plan.lookDescription);
      expect(prompt).toMatch(/do not infer or add any makeup from the overall look name or description/i);
    }
    expect(prompts[0]).toContain("HARD EXCLUSIONS — not applied yet: base makeup; contour and shading; eye makeup; brow color; decorative face-paint details; lip color; setting products");
    expect(prompts[1]).toContain("even, opaque matte-white face-paint base over the entire face");
    expect(prompts[1]).toContain("including both eyelids and the full lip surface");
    expect(prompts[1]).toContain("Lips must be matte white like the rest of the face");
    expect(prompts[1]).toContain("Cover all facial skin so no skin tone shows");
    expect(prompts[1]).toContain("only natural irises and brows retain color");
    expect(prompts[1]).toContain("Add no other color, contour, shading, liner, or makeup");
    expect(prompts[1]).toContain("HARD EXCLUSIONS — not applied yet: contour and shading; eye makeup; brow color; decorative face-paint details; lip color; setting products");
    expect(prompts[1]).not.toMatch(/harlequin|dripping black|deep black lips/i);
    expect(prompts[2]).toContain("HARD EXCLUSIONS — not applied yet: eye makeup; brow color; decorative face-paint details; lip color; setting products");
    expect(prompts[3]).toContain("HARD EXCLUSIONS — not applied yet: brow color; decorative face-paint details; lip color; setting products");
    expect(prompts[4]).toContain("HARD EXCLUSIONS — not applied yet: decorative face-paint details; lip color; setting products");
    expect(prompts[5]).toContain("HARD EXCLUSIONS — not applied yet: lip color; setting products");
    expect(prompts[6]).toContain("HARD EXCLUSIONS — not applied yet: setting products");
    expect(prompts[7]).toContain("HARD EXCLUSIONS — no makeup layers remain to be added");
  });

  it("rejects a reordered plan that violates makeup dependencies", () => {
    const plan = buildClownNo1MakeupMapPlan();
    const reversed = [...plan.steps];
    [reversed[0], reversed[1]] = [reversed[1], reversed[0]];
    expect(() => validateMakeupMapPlan({ ...plan, steps: reversed })).toThrow(/Skin Prep must come before Base/);
  });
});
