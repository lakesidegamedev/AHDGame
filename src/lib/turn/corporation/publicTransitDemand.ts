/**
 * Turn-side builder for the opt-in Public Transit vs. Automobiles & Highways
 * mobility demand stage (`gameConfig.producerPublicTransitStage >= 1`).
 *
 * Bridges regional politicalMetrics / stateMetrics, enacted primary transit &
 * highway laws (`statePolicies`), and enacted state transport budgets into the
 * pure rules in `mobilityDemandRules.ts`. Never runs when the switch is off.
 */
import type { Db } from "mongodb";
import type { CommodityType } from "@/lib/constants/commodities";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { currencyForCountry } from "@/lib/currency/sectorFxSpread";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import type { HouseholdSpec } from "@/lib/market/producerMarket/householdDemandRules";
import {
  applyPublicMobilityFunding,
  extractTransportFundingIndexes,
  resolveStateTransportFundingIndexes,
  type EnactedTransportPolicyRow,
  type FundingEntryWithBudgetLines,
  type MobilityHouseholdWeights,
  type StateMobilityInput,
  type StateMobilityProfile,
} from "@/lib/market/producerMarket/mobilityDemandRules";
import { shadowBook } from "@/lib/market/producerMarket/shadowCarryRules";
import type { CorporationLookups } from "./types";

const LAW_COUNTRY_PREFIXES = ["us", "uk", "ca", "de", "jp", "cn", "ru", "dd"] as const;

export const PRIMARY_TRANSPORT_LAW_IDS: readonly string[] = LAW_COUNTRY_PREFIXES.flatMap((cc) => [
  `${cc}.infrastructure.transit.primary`,
  `${cc}.infrastructure.highways.primary`,
]);

/**
 * Loads enacted primary transit and highway law levels in one filtered read.
 * Only called when `producerPublicTransitStage >= 1`.
 */
export async function loadEnactedTransportPolicyLevels(
  db: Db
): Promise<ReturnType<typeof extractTransportFundingIndexes>> {
  const rows = await statePoliciesCollection<EnactedTransportPolicyRow>(db)
    .find(
      { legislationTypeId: { $in: [...PRIMARY_TRANSPORT_LAW_IDS] } },
      {
        projection: {
          scope: 1,
          stateId: 1,
          countryId: 1,
          legislationTypeId: 1,
          policyOptionIndex: 1,
        },
      }
    )
    .toArray();
  return extractTransportFundingIndexes(rows);
}

function fxRateForCountry(lookups: CorporationLookups, countryId: string): number {
  const budget = lookups.federalBudgets.find((b) => String(b.countryId) === countryId);
  const code = (budget && resolveCountryCurrencyCode(budget)) || currencyForCountry(countryId);
  const rate = code ? lookups.exchangeRatesByCurrency.get(code as never) : undefined;
  return rate != null && Number.isFinite(rate) && rate > 0 ? rate : 1;
}

function resolveBuiltMobilityScores(
  lookups: CorporationLookups,
  stateId: string
): { transitScore?: number; highwayScore?: number } {
  const board = lookups.politicalBoardByState?.get(stateId);
  if (board) {
    const transit = board["infrastructure.transit"];
    const hw = board["infrastructure.highways"];
    const cond = board["infrastructure.condition"];
    const highwayScore =
      typeof hw === "number" && typeof cond === "number"
        ? 0.7 * hw + 0.3 * cond
        : typeof hw === "number"
          ? hw
          : typeof cond === "number"
            ? cond
            : undefined;
    return {
      transitScore: typeof transit === "number" ? transit : undefined,
      highwayScore,
    };
  }
  const infra = lookups.stateMetricsByState?.get(stateId)?.infrastructure;
  return {
    transitScore: infra?.publicTransit?.value,
    highwayScore: infra?.roadCondition?.value ?? infra?.transportEfficiency?.value,
  };
}

/**
 * Builds the opt-in mobility overlay: reallocates federal infrastructure
 * without double-counting, adds state transport budgets split by state
 * transit/highway balance, and returns per-state household mobility weights.
 */
export function buildPublicTransitOverlay<T extends FundingEntryWithBudgetLines>(input: {
  funding: readonly T[];
  lookups: CorporationLookups;
  states: ReadonlyArray<{
    _id: unknown;
    countryId?: string;
    gdp?: number;
    population?: number;
  }>;
  plantShareByCountry: ReadonlyMap<string, number>;
  enactedPolicies?: ReturnType<typeof extractTransportFundingIndexes>;
  basket?: Readonly<Partial<Record<CommodityType, number>>>;
  /** False when public purchases are paid from Treasury cash (see applyPublicMobilityFunding). */
  includeStateBudgets: boolean;
}): {
  funding: T[];
  profilesByState: Map<string, StateMobilityProfile>;
  householdWeightsByState: Map<string, MobilityHouseholdWeights>;
} {
  const { lookups } = input;
  const mobilityStates: StateMobilityInput[] = [];
  for (const s of input.states) {
    const countryId = s.countryId ?? "";
    if (!countryId) continue;
    const stateId = String(s._id);
    const rate = fxRateForCountry(lookups, countryId);
    const rawStateTransport = lookups.stateTransportSpendingByState?.get(stateId) ?? 0;
    const built = resolveBuiltMobilityScores(lookups, stateId);
    const enacted = input.enactedPolicies
      ? resolveStateTransportFundingIndexes(countryId, stateId, input.enactedPolicies)
      : {};
    mobilityStates.push({
      stateId,
      countryId,
      population: s.population ?? lookups.statePopulationByState?.get(stateId) ?? 0,
      gdpWeight: Math.max(0, s.gdp ?? 0),
      transitScore: built.transitScore,
      highwayScore: built.highwayScore,
      transitFundingIndex: enacted.transitFundingIndex,
      highwayFundingIndex: enacted.highwayFundingIndex,
      incomeShares: lookups.stateIncomeSharesByState?.get(stateId),
      povertyRatePct: lookups.stateMetricsByState?.get(stateId)?.economic?.povertyRate?.value,
      stateTransportAnnualAnchor: rawStateTransport > 0 ? rawStateTransport / rate : 0,
    });
  }
  return applyPublicMobilityFunding({
    funding: input.funding,
    states: mobilityStates,
    plantShareByCountry: input.plantShareByCountry,
    turnsPerYear: TURNS_PER_YEAR,
    basket: input.basket,
    includeStateBudgets: input.includeStateBudgets,
  });
}

/**
 * Applies per-state public transit (`freight`) vs. automobile (`vehicles`)
 * weights onto a standard `HouseholdSpec`'s products, adding `freight` cleanly
 * if the active basket omitted it (e.g. `CONSUMER_ECONOMY_BASKET`).
 */
export function applyMobilityWeightsToProducts(input: {
  products: readonly HouseholdSpec["products"][number][];
  mobilityWeights: MobilityHouseholdWeights;
  stateId: string;
  countryId: string;
  referencePrice: (commodity: CommodityType, stateId: string) => number | null;
  priceHeadroom: number;
}): HouseholdSpec["products"][number][] {
  const { mobilityWeights, stateId, countryId } = input;
  let hasFreight = false;
  const next = input.products.map((p) => {
    if (p.commodity === "freight") {
      hasFreight = true;
      return { ...p, weight: mobilityWeights.freightWeight };
    }
    if (p.commodity === "vehicles") {
      return { ...p, weight: mobilityWeights.vehiclesWeight };
    }
    return p;
  });
  if (!hasFreight && mobilityWeights.freightWeight > 0) {
    const px = input.referencePrice("freight", stateId);
    if (px != null && Number.isFinite(px) && px > 0) {
      next.push({
        commodity: "freight",
        book: shadowBook(`state:${stateId}`, "freight", countryId),
        maximumUnitPrice: px * input.priceHeadroom,
        weight: mobilityWeights.freightWeight,
      });
    }
  }
  return next;
}
