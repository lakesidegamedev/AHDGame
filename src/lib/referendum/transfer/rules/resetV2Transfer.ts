import { normalizeConvertedMetricBoard } from "@/lib/resetMetrics/rules/convertedBoard";
import {
  buildResetLawOpeningBoard,
  type ResetLawOpeningBoard,
} from "@/lib/resetLegislation/rules/openingBoard";
import type { OpeningLawReference } from "@/lib/resetLegislation/openingLaw";
import type { ResetRegionalOpeningBoard } from "@/lib/resetFinance/rules/regionalOpeningBoard";
import type { ResetMetricSnapshot } from "@/lib/resetMetrics/rules/snapshot";
import type { ResetCountry } from "@/lib/resetLegislation/fundingOwner";

function rekeyReference(
  reference: OpeningLawReference,
  countryId: ResetCountry,
  scale: number
): OpeningLawReference {
  return {
    ...reference,
    key: `${countryId}:regional:${reference.familyId}`,
    country: countryId,
    scope: "regional",
    sourceComponents: reference.sourceComponents.map((component) => ({
      ...component,
      annualBooked: component.annualBooked * scale,
    })),
  };
}

export function transferResetV2MetricToIreland(
  source: ResetMetricSnapshot,
  regionId: string,
  scale = 1
): ResetMetricSnapshot {
  return normalizeConvertedMetricBoard(transferResetV2Metric(source, "IE", regionId, scale));
}

export function transferResetV2Metric(
  source: ResetMetricSnapshot,
  countryId: ResetCountry,
  regionId: string,
  scale: number
): ResetMetricSnapshot {
  if (!Number.isFinite(scale) || scale <= 0)
    throw new Error("Invalid regional transfer currency scale");
  return {
    ...source,
    _id: `${countryId}:${regionId}`,
    countryId,
    scope: "regional",
    regionId,
    observations: Object.fromEntries(
      Object.entries(source.observations).map(([id, value]) => [
        id,
        id === "02" && value.value != null
          ? {
              ...value,
              value: value.value * scale,
              ...(value.householdBasis
                ? {
                    householdBasis: {
                      ...value.householdBasis,
                      median: value.householdBasis.median * scale,
                    },
                  }
                : {}),
            }
          : { ...value },
      ])
    ),
    history:
      source.history &&
      Object.fromEntries(
        Object.entries(source.history).map(([id, points]) => [
          id,
          points.map((point) => ({
            ...point,
            value: point.value * (id === "02" ? scale : 1),
          })),
        ])
      ),
    openingValues: scaleHouseholdValue(source.openingValues, scale),
    priorValues: scaleHouseholdValue(source.priorValues, scale),
  };
}

function scaleHouseholdValue<T extends number | null>(
  values: Record<string, T> | undefined,
  scale: number
): Record<string, T | number> | undefined {
  const income = values?.["02"];
  return income == null ? values : { ...values, "02": income * scale };
}

export function transferResetV2LawToIreland(
  source: ResetLawOpeningBoard,
  regionId: string,
  scale = 1
): ResetLawOpeningBoard {
  return transferResetV2Law(source, "IE", regionId, scale);
}

export function transferResetV2Law(
  source: ResetLawOpeningBoard,
  countryId: ResetCountry,
  regionId: string,
  scale: number
): ResetLawOpeningBoard {
  return buildResetLawOpeningBoard({
    worldId: source.worldId,
    countryId,
    regionId,
    sourceTurn: source.sourceTurn,
    // The incoming opening is inherited from another territorial law book.
    modeled: true,
    modeledOpening: source.modeledOpening,
    references: Object.values(source.references).map((reference) =>
      rekeyReference(reference, countryId, scale)
    ),
  });
}

export function transferResetV2FiscalToIreland(
  source: ResetRegionalOpeningBoard,
  regionId: string,
  scale = 1
): ResetRegionalOpeningBoard {
  return transferResetV2Fiscal(source, "IE", regionId, scale);
}

export function transferResetV2Fiscal(
  source: ResetRegionalOpeningBoard,
  countryId: ResetCountry,
  regionId: string,
  scale: number
): ResetRegionalOpeningBoard {
  if (!Number.isFinite(scale) || scale <= 0)
    throw new Error("Invalid regional transfer currency scale");
  return {
    ...source,
    _id: `${countryId}:${regionId}`,
    countryId,
    regionId,
    annualSpending: source.annualSpending * scale,
    familyOwned: source.familyOwned * scale,
    otherExistingServices: source.otherExistingServices * scale,
    ...(source.existingServicesByCategory
      ? {
          existingServicesByCategory: Object.fromEntries(
            Object.entries(source.existingServicesByCategory).map(([category, amount]) => [
              category,
              amount * scale,
            ])
          ),
        }
      : {}),
    allocatedClaims: source.allocatedClaims.map((claim) => ({
      ...claim,
      annualBooked: claim.annualBooked * scale,
    })),
  };
}
