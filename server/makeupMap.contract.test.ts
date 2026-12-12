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

  it("keeps the reusable character anchor neutral and applies the choker only to this look", () => {
    const plan = buildClownNo1MakeupMapPlan();
    const anchor = buildMakeupMapFaceLockPrompt(plan);
    const firstStep = buildMakeupMapStepPrompt(plan, 0);
    const laterStep = buildMakeupMapStepPrompt(plan, 1);
    expect(anchor).toContain("neutral for reuse across different looks and modes");
    expect(anchor).not.toMatch(/chain choker/i);
    expect(firstStep).toContain("Add a simple black chain choker");
    expect(laterStep).toContain("Preserve the existing simple black chain choker");
  });

  it("rejects a reordered plan that violates makeup dependencies", () => {
    const plan = buildClownNo1MakeupMapPlan();
    const reversed = [...plan.steps];
    [reversed[0], reversed[1]] = [reversed[1], reversed[0]];
    expect(() => validateMakeupMapPlan({ ...plan, steps: reversed })).toThrow(/Skin Prep must come before Base/);
  });
});
