/**
 * Existing poverty statutes keep their funded relief until replaced.
 * openingPovertyPrograms uses the same opening choices and authored responses
 * as the law catalog; a replacement suppresses its entire opening family.
 */
import { resetLawFamilies } from "@/lib/resetLegislation/catalog";
import { familyMetricEffects } from "@/lib/resetLegislation/rules/familyMetricEffects";
import { openingChoice1991 } from "@/lib/resetLegislation/rules/reviewCatalog";
import type { ResetLawOpeningBoard } from "@/lib/resetLegislation/rules/openingBoard";
import type { PovertyProgram } from "./poverty";

const POVERTY_FAMILY_IDS = resetLawFamilies
  .filter((family) => family.primaryMetricIds.includes("03"))
  .map((family) => family.id);
const key = (row: { country: string; scope: string; regionId?: string; familyId: string }) =>
  `${row.country}:${row.scope}:${row.regionId ?? ""}:${row.familyId}`;

export function openingMetricPrograms(input: {
  worldId: string;
  boards: readonly Pick<
    ResetLawOpeningBoard,
    "countryId" | "scope" | "regionId" | "sourceTurn" | "references"
  >[];
  replacements: readonly PovertyProgram[];
  accounts: readonly {
    _id: string;
    countryId: string;
    familyAnnualDemand?: Record<string, number>;
  }[];
  familyIds?: readonly string[];
}): PovertyProgram[] {
  const replaced = new Set(input.replacements.map(key));
  const out: PovertyProgram[] = [];
  for (const board of input.boards) {
    for (const familyId of input.familyIds ?? POVERTY_FAMILY_IDS) {
      const reference = board.references[familyId];
      const identity = {
        country: board.countryId,
        scope: board.scope,
        regionId: board.regionId,
        familyId,
      };
      if (!reference || reference.status === "not-offered" || replaced.has(key(identity))) continue;
      const family = resetLawFamilies.find((candidate) => candidate.id === familyId);
      if (!family) continue;
      if (board.scope === "national") {
        if (reference.status === "no-dedicated-law" || reference.sourceComponents.length === 0)
          continue;
        const effects = familyMetricEffects(family, openingChoice1991(reference));
        if (!effects) continue;
        const id = `${input.worldId}:${board.countryId}:national:${familyId}`;
        const account = input.accounts.find(
          (candidate) =>
            candidate.countryId === board.countryId &&
            candidate.familyAnnualDemand?.[familyId] !== undefined
        );
        out.push({
          ...identity,
          _id: id,
          fundingAccountId: account?._id ?? "unsettled_opening_account",
          effectiveTurn: board.sourceTurn,
          choice: openingChoice1991(reference),
          primaryMetricEffects: effects,
        });
      } else {
        if (!family.availability.regional.includes(board.countryId)) continue;
        const effects = familyMetricEffects(family, openingChoice1991(reference));
        if (!effects) continue;
        const id = `${input.worldId}:${board.countryId}:${board.regionId ?? "national"}:${familyId}`;
        if (reference.sourceComponents.length === 0) {
          // Regional families always start at a real opening baseline (center) so enacting
          // a lower-response right-wing law produces negative net pressure, never positive.
          out.push({
            ...identity,
            _id: `${id}:opening`,
            fundingAccountId: "regional_budget",
            effectiveTurn: board.sourceTurn,
            choice: openingChoice1991(reference),
            settlementLawId: `opening:${familyId}`,
            openingAnnualBooked: 0,
            primaryMetricEffects: effects,
          });
          continue;
        }
        const total = reference.sourceComponents.reduce(
          (sum, source) => sum + Math.max(0, source.annualBooked),
          0
        );
        for (const source of reference.sourceComponents) {
          const weight =
            total > 0
              ? Math.max(0, source.annualBooked) / total
              : 1 / reference.sourceComponents.length;
          out.push({
            ...identity,
            _id: `${id}:${source.sourceId}`,
            fundingAccountId: "regional_budget",
            effectiveTurn: board.sourceTurn,
            choice: openingChoice1991(reference),
            settlementLawId: source.sourceId,
            // Modeled regional sources stay in force at equilibrium until their first annual
            // budget settlement row is written, while still carrying real settlementLawId matching.
            openingAnnualBooked: source.sourceId.startsWith("modeled:")
              ? 0
              : Math.max(0, source.annualBooked),
            primaryMetricEffects: effects.map((effect) => ({
              ...effect,
              favorableNormalizedPoints: effect.favorableNormalizedPoints * weight,
            })),
          });
        }
      }
    }
  }
  return out;
}

export const openingPovertyPrograms = openingMetricPrograms;
