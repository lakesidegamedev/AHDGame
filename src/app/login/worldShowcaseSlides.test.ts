import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RP_ACTIVE_COUNTRIES } from "@/lib/world/rp/rpModeManifest";
import { WORLD_SHOWCASE_SLIDES } from "./worldShowcaseSlides";

describe("WORLD_SHOWCASE_SLIDES", () => {
  it("covers every playable World Iteration nation exactly once", () => {
    const nationCodes = WORLD_SHOWCASE_SLIDES.filter((slide) => slide.kind === "nation").map(
      (slide) => slide.flagCode
    );
    expect(nationCodes).toHaveLength(RP_ACTIVE_COUNTRIES.length);
    expect(new Set(nationCodes)).toEqual(new Set(RP_ACTIVE_COUNTRIES));
  });

  it("includes unique slides backed by existing self-hosted WebP assets", () => {
    const ids = new Set<string>();
    for (const slide of WORLD_SHOWCASE_SLIDES) {
      expect(ids.has(slide.id)).toBe(false);
      ids.add(slide.id);
      expect(slide.imageSrc.startsWith("/static/heroes/")).toBe(true);
      expect(slide.accent).toMatch(/^#[0-9a-f]{6}$/i);
      expect(slide.title.trim().length).toBeGreaterThan(0);
      expect(slide.landmark.trim().length).toBeGreaterThan(0);
      expect(slide.location.trim().length).toBeGreaterThan(0);
      expect(slide.coordinates.trim().length).toBeGreaterThan(0);

      const diskPath = path.join(process.cwd(), "public", slide.imageSrc.replace(/^\//, ""));
      expect(fs.existsSync(diskPath), `Missing asset: ${slide.imageSrc}`).toBe(true);
    }
  });

  it("interleaves global civic landmarks rather than grouping them together", () => {
    const institutionIndices = WORLD_SHOWCASE_SLIDES.flatMap((slide, index) =>
      slide.kind === "institution" ? [index] : []
    );
    expect(institutionIndices.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < institutionIndices.length; i++) {
      expect(institutionIndices[i] - institutionIndices[i - 1]).toBeGreaterThanOrEqual(4);
    }
  });
});
