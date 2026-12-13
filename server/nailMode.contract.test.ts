import { describe, expect, it } from "vitest";
import {
  NAIL_MODE_DESIGNS,
  NAIL_MODE_GENERATED_IMAGE_COUNT,
  NAIL_MODE_MAX_TASK_ATTEMPTS,
  NAIL_MODE_PRODUCT_PAGE_COUNT,
  NAIL_MODE_SPIDER_LINE_ART_RETRY_INSTRUCTION,
  NAIL_MODE_STAGES,
  buildDefaultNailModePlan,
  buildNailModeColorDesignPrompt,
  buildNailModeLineArtPrompt,
  buildNailModeStepPrompt,
  estimateNailModeCost,
  validateNailModePlan,
} from "../shared/nailMode";
import sharp from "sharp";
import type { NailModeRunState } from "../shared/nailMode";
import { buildNailModePageHeaderSvg, buildNailModePdfUnderLimit, buildNailModeProductPagesFromSources } from "./generators/nailMode";

describe("Nail Mode pilot plan and generation contract", () => {
  it("builds the ten-page Manor Nails No. 1 pilot with ten locked motifs and five ordered steps", () => {
    const plan = buildDefaultNailModePlan();
    expect(plan.productName).toBe("Manor Nails No. 1");
    expect(plan.productPageCount).toBe(10);
    expect(plan.generatedImageCount).toBe(26);
    expect(plan.designs).toHaveLength(10);
    expect(plan.designs.map(item => item.id)).toEqual(NAIL_MODE_DESIGNS.map(item => item.id));
    expect(plan.steps.map(item => item.id)).toEqual(NAIL_MODE_STAGES.map(item => item.id));
    expect(validateNailModePlan(plan)).toEqual(plan);
  });

  it("estimates the entire pilot and reserves one retry for each of the 26 image actions", () => {
    const estimate = estimateNailModeCost();
    expect(estimate).toMatchObject({
      productPages: NAIL_MODE_PRODUCT_PAGE_COUNT,
      designMotifs: 10,
      generatedImages: NAIL_MODE_GENERATED_IMAGE_COUNT,
      imageAttemptsAtBaseEstimate: 26,
      maximumImageAttemptsWithOneRetryPerImage: 26 * NAIL_MODE_MAX_TASK_ATTEMPTS,
    });
    expect(estimate.estimatedImageOutputCostUsd).toBeCloseTo(26 * 1_569 * 30 / 1_000_000, 10);
    expect(estimate.estimatedRetryReserveUsd).toBeCloseTo(26 * 6_273 * 30 / 1_000_000, 10);
    expect(estimate.maximumEstimatedImageOutputCostUsd).toBeCloseTo(estimate.estimatedImageOutputCostUsd + estimate.estimatedRetryReserveUsd, 10);
    expect(estimate.estimateScope).toContain("Reference-image input tokens");
    expect(estimate.estimateScope).toContain("text-input tokens");
  });

  it("makes the line-art prompt an edit of the exact matching color motif source", () => {
    const plan = buildDefaultNailModePlan();
    const colorPrompt = buildNailModeColorDesignPrompt(plan, 0);
    const linePrompt = buildNailModeLineArtPrompt(plan, 0);
    expect(colorPrompt).toContain("Gothic rose");
    expect(colorPrompt).toContain("12 mm wide");
    expect(linePrompt).toContain("supplied matching full-color source image");
    expect(linePrompt).toContain("Preserve the source silhouette, scale, angle, spacing, proportions, and every design mark exactly");
    expect(linePrompt).toContain("Gothic rose");
  });

  it("builds a Spider-only simplification prompt without the standard preserve-every-mark constraint", () => {
    const plan = buildDefaultNailModePlan();
    const spiderIndex = plan.designs.findIndex(item => item.id === "spider");
    const prompt = buildNailModeLineArtPrompt(plan, spiderIndex, true);
    expect(prompt).toContain(NAIL_MODE_SPIDER_LINE_ART_RETRY_INSTRUCTION);
    expect(prompt).toContain("Remove only the decorative scrollwork from the body");
    expect(prompt).toContain("eight short, thick legs");
    expect(prompt).toContain("12 mm wide");
    expect(prompt).not.toContain("Do not add or remove any element");
    expect(() => buildNailModeLineArtPrompt(plan, 0, true)).toThrow(/only available for the Spider motif/);
  });

  it("keeps every nail tutorial prompt scoped to its current layer and excludes future layers", () => {
    const plan = buildDefaultNailModePlan();
    const prompts = plan.steps.map((_, index) => buildNailModeStepPrompt(plan, index));
    expect(prompts).toHaveLength(5);
    expect(prompts[0]).toContain("CURRENT STEP ONLY — Base coat");
    expect(prompts[0]).toContain("HARD EXCLUSIONS — not applied yet: base color; main shape; detail; top coat");
    expect(prompts[0]).toContain("No color, motif, decorative detail, or glossy top-coat shine");
    expect(prompts[1]).toContain("HARD EXCLUSIONS — not applied yet: main shape; detail; top coat");
    expect(prompts[2]).toContain("HARD EXCLUSIONS — not applied yet: detail; top coat");
    expect(prompts[2]).toContain("matching approved hero motif");
    expect(prompts[2]).toContain("Do not show any part of these future layers");
    expect(prompts[3]).toContain("HARD EXCLUSIONS — not applied yet: top coat");
    expect(prompts[4]).toContain("HARD EXCLUSIONS — all layers are already present");
    expect(prompts[4]).toContain("Add no new design marks or colors");
  });

  it("rejects duplicate motifs and reordered layers", () => {
    const plan = buildDefaultNailModePlan();
    const duplicate = { ...plan, designs: plan.designs.map((item, index) => index === 1 ? { ...item, id: plan.designs[0].id } : item) };
    expect(() => validateNailModePlan(duplicate)).toThrow(/appears more than once/);
    const reordered = [...plan.steps];
    [reordered[0], reordered[1]] = [reordered[1], reordered[0]];
    expect(() => validateNailModePlan({ ...plan, steps: reordered })).toThrow(/required base coat order/);
  });

  it("keeps one separate brand eyebrow above one large title and assembles ten 300-DPI pages in order", async () => {
    const header = buildNailModePageHeaderSvg("Manor Nails No. 1", 355);
    expect(header.match(/<text\b/g)).toHaveLength(2);
    expect(header).toContain('y="175"');
    expect(header).toContain('y="355"');
    expect(header).toContain("BORO MANOR · NAIL MODE");
    expect(header).toContain("Manor Nails No. 1");

    const ink = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 35, g: 24, b: 34 } } }).png().toBuffer();
    const plan = buildDefaultNailModePlan();
    const state = { id: "assembly-test", plan, tasks: Array.from({ length: 26 }) } as unknown as NailModeRunState;
    const pages = await buildNailModeProductPagesFromSources(state, Array.from({ length: 26 }, () => ink));
    expect(pages.map(page => page.title)).toEqual([
      "Cover", "Print & Apply Instructions", "Full-Color Decal Sheet", "Color-Your-Own Line-Art Sheet",
      "Step 01 · Base coat", "Step 02 · Base color", "Step 03 · Main shape", "Step 04 · Detail", "Step 05 · Top coat",
      "Blank Nail Practice Chart",
    ]);
    const metadata = await Promise.all(pages.map(page => sharp(page.bytes).metadata()));
    expect(metadata.every(item => item.width === 2550 && item.height === 3300)).toBe(true);
    const pdf = await buildNailModePdfUnderLimit(pages);
    expect(pdf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(pdf.byteLength).toBeLessThan(20 * 1024 * 1024);
  }, 30_000);
});
