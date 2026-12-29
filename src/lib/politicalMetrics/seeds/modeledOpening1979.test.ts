import { describe, expect, it } from "vitest";
import type { PoliticalMetricId } from "../types";
import type { CountryId } from "@/lib/constants/countries";
import { countryLeanFromParties } from "../derive/countryLean";
import { deriveCountryBoard } from "../derive/deriveFamilies";
import { regionBundleFor } from "@/lib/admin/seedDiagnostic/regionBundles";
import { partySeedsForPreset } from "@/lib/seeds/partySeedRegistry";
import { loadSeededStateMetrics } from "@/lib/states/conditions/seedMetricsLoader";
import {
  APPROVAL_AFFINITY_WEIGHT,
  APPROVAL_OBJECTIVE_WEIGHT,
  affinityScore,
  approvalNeutralFor,
  objectiveScore,
} from "@/lib/politicalLegislation/rules/approval";
import { getModeledOpening1979, getNonPlayableBoards } from "./nonPlayableBoards";
import { MODELED_1979_BOARD_COUNTRY_IDS, politicalBoardSchema } from "./nonPlayableBoardsSchema";

const PRESET = "1979-default";
const BOARDS = getModeledOpening1979().boards;

describe("modeled 1979 political opening", () => {
  it("covers exactly the core countries the older board file lacks", () => {
    expect(Object.keys(BOARDS).sort()).toEqual([...MODELED_1979_BOARD_COUNTRY_IDS].sort());
    for (const id of MODELED_1979_BOARD_COUNTRY_IDS) {
      expect(getNonPlayableBoards()[PRESET]?.[id], id).toBeUndefined();
    }
  });

  it.each(MODELED_1979_BOARD_COUNTRY_IDS)("matches the 1979 regional metrics for %s", (id) => {
    const country: CountryId = id;
    const regions = regionBundleFor(country, PRESET) ?? [];
    expect(Object.keys(BOARDS[country]).sort()).toEqual(regions.map((r) => String(r._id)).sort());
    const metrics = new Map(
      loadSeededStateMetrics(country, PRESET).map((row) => [String(row._id), row])
    );
    const lean = countryLeanFromParties(partySeedsForPreset(country, PRESET), PRESET);
    let weighted = 0;
    let total = 0;
    for (const region of regions) {
      const flat: Record<string, number> = {};
      for (const [category, values] of Object.entries(metrics.get(String(region._id)) ?? {})) {
        if (!values || typeof values !== "object") continue;
        for (const [key, value] of Object.entries(values)) {
          const n = (value as { value?: number } | null)?.value;
          if (typeof n === "number" && Number.isFinite(n)) flat[`${category}.${key}`] = n;
        }
      }
      const derived = deriveCountryBoard({
        countryId: country,
        legacy: flat,
        macro: flat,
        year: 1979,
        lean,
      });
      expect(derived.unauthored).toEqual([]);
      const board = BOARDS[country][String(region._id)];
      expect(politicalBoardSchema.safeParse(board).success).toBe(true);
      for (const [family, row] of Object.entries(derived.values)) {
        expect(board[family as PoliticalMetricId], family).toBe(Math.round(row.value * 10) / 10);
      }
      weighted +=
        (APPROVAL_OBJECTIVE_WEIGHT * objectiveScore(board) +
          APPROVAL_AFFINITY_WEIGHT * affinityScore(board, 0)) *
        region.population;
      total += region.population;
    }
    expect(approvalNeutralFor(country, PRESET)).toBeCloseTo(weighted / total, 2);
  });
});
