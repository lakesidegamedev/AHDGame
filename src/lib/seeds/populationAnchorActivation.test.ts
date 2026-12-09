import { describe, expect, it } from "vitest";
import { applyEra1991Adjustments } from "@/lib/countries/us/data/usStateMetrics1991";
import { ieStateMetrics } from "@/lib/countries/ie/data/ieStateMetrics";
import { jpStateMetrics } from "@/lib/countries/jp/data/jpStateMetrics";
import { brStateMetrics } from "@/lib/countries/br/data/brStateMetrics";
import { cnStateMetrics } from "@/lib/countries/cn/data/cnStateMetrics";
import { ukStateMetrics } from "@/lib/countries/uk/data/ukStateMetrics";
import { iePopulationAnchors1991 } from "@/lib/countries/ie/data/iePopulationAnchors";
import { jpPopulationAnchors1991 } from "@/lib/countries/jp/data/jpPopulationAnchors";
import { brPopulationAnchors1991 } from "@/lib/countries/br/data/brPopulationAnchors";
import { cnPopulationAnchors1991 } from "@/lib/countries/cn/data/cnPopulationAnchors";
import { ukPopulationAnchors1991 } from "@/lib/countries/uk/data/ukPopulationAnchors";

/**
 * Regression: the seed-metric constants must carry `countryId` so that
 * `applyEra1991Adjustments` can resolve `getRegionPopulationAnchor(countryId, …)`.
 * Without it the anchor lookup misses and medianAge falls back to the generic
 * −5 blanket shift (bug: Dublin 1991 was 33.6 instead of the authored 29).
 */
type AnchorMap = Record<string, { medianAge: number; birthRate: number }>;
const CASES: Array<[string, typeof ieStateMetrics, AnchorMap, string]> = [
  ["IE", ieStateMetrics, iePopulationAnchors1991, "DUB"],
  ["JP", jpStateMetrics, jpPopulationAnchors1991, "KAN"],
  ["BR", brStateMetrics, brPopulationAnchors1991, "SUDESTE"],
  ["CN", cnStateMetrics, cnPopulationAnchors1991, "HD"],
  ["UK", ukStateMetrics, ukPopulationAnchors1991, "LON"],
];

describe("1991 population anchors activate (countryId present on seed metrics)", () => {
  for (const [country, metrics, anchors, region] of CASES) {
    it(`${country}: seed metrics carry countryId="${country}"`, () => {
      for (const m of metrics) {
        expect((m as { countryId?: string }).countryId, `${country} ${String(m._id)}`).toBe(
          country
        );
      }
    });

    it(`${country}: applyEra1991Adjustments uses the authored anchor for ${region}`, () => {
      const seed = metrics.find((m) => String(m._id) === region)!;
      const adjusted = applyEra1991Adjustments(seed);
      expect(adjusted.population?.medianAge?.value).toBe(anchors[region].medianAge);
      expect(adjusted.population?.birthRate?.value).toBe(anchors[region].birthRate);
    });
  }
});
