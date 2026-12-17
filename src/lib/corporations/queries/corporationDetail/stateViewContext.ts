import type { Db } from "mongodb";
import { findMergedRegionMetricsMany } from "@/lib/macroMetrics/merge";
import { loadEconomicModelsByCountry } from "@/lib/economicModels/queries";
import type { EconomicModelState } from "@/lib/constants/economicModels";
import type { FederalBudget } from "@/lib/db/types/budget";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { GameState } from "@/lib/db/types/gameState";
import type { StateResourceCapacity } from "@/lib/db/types/stateResourceCapacity";
import type { TurnReferenceData, TurnStateProjection } from "@/lib/corporations/turnReferenceData";
import type { PoliticalMetricsDoc } from "@/lib/db/types/politicalMetrics";
import { loadOwnedMetricInputs } from "@/lib/resetMetrics/loadOwnedInputs";
import { ownedPoliticalModifiers } from "@/lib/resetMetrics/rules/ownedInputs";
import { buildPoliticalBaseModifiers } from "@/lib/politicalLegislation/marginAdapter";
import type { MacroEconomicValues, StateMetricValues } from "@/lib/constants/corporations";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";

export interface StateViewContext {
  states: TurnStateProjection[];
  uniqueStateIds: string[];
  stateNameMap: Map<string, string>;
  stateCountryMap: Map<string, string>;
  stateResourceCapacityByState: Map<string, StateResourceCapacity["resources"]>;
  stateMetricsMap: Map<string, StateMetricValues>;
  politicalBaseModifiersByState: Map<string, ReturnType<typeof buildPoliticalBaseModifiers>>;
  macroByCountry: Map<string, MacroEconomicValues>;
  /** Per-country investor confidence for the expropriation-risk display (spec
   * §12.4 feed 1): same source the turn reads, so display and turn stay aligned. */
  investorConfidenceByCountry: Map<string, number | undefined>;
  /** Per-country SOCI for the SOE overreach term: same source the turn reads. */
  sociByCountry: Map<string, number>;
  /** Per-country lagged economic model for the alignment margin term. */
  economicModelByCountry: Map<string, EconomicModelState>;
  federalBudgets: FederalBudget[];
  gameState: GameState | null;
}

type StateMetricsDoc = Awaited<ReturnType<typeof findMergedRegionMetricsMany>>[number];

/**
 * State-scoped view context for the corporation detail view.
 *
 * Loads the merged region metrics, extraction capacities, game era state,
 * political margin overlays (SP4 §4a, playable regions only among this
 * corp's states), and the federal budgets behind the macro, investor-
 * confidence, and SOCI maps.
 */
export async function loadStateViewContext(
  db: Db,
  corporation: Corporation,
  sectors: CorporateSector[],
  allStates: TurnReferenceData["allStates"]
): Promise<StateViewContext> {
  const allStateIds = [corporation.headquartersState, ...sectors.map((s) => s.stateId)];
  const uniqueStateIds = [...new Set(allStateIds)];
  const uniqueStateIdSet = new Set(uniqueStateIds);
  const [stateMetricsDocs, stateResourceCapacityDocs, gameState]: [
    StateMetricsDoc[],
    StateResourceCapacity[],
    GameState | null,
  ] =
    uniqueStateIds.length > 0
      ? await Promise.all([
          // Legacy-shaped view for the margin engine's stored reads.
          findMergedRegionMetricsMany(db, { _id: { $in: uniqueStateIds } }),
          stateResourceCapacityCollection(db)
            .find(
              { stateId: { $in: uniqueStateIds } },
              { projection: { stateId: 1, resources: 1 } }
            )
            .toArray(),
          gameStateCollection(db).findOne(
            { _id: "current" },
            {
              projection: {
                preset: 1,
                currentYear: 1,
                currentTurn: 1,
                hardwareInputReliefStartTurn: 1,
                stockHoldingTaxStartTurn: 1,
                passThroughOwnerTaxStartTurn: 1,
                startingYear: 1,
              },
            }
          ),
        ])
      : [
          [],
          [],
          await gameStateCollection(db).findOne(
            { _id: "current" },
            { projection: { stockHoldingTaxStartTurn: 1, passThroughOwnerTaxStartTurn: 1 } }
          ),
        ];
  const states = allStates.filter((s) => uniqueStateIdSet.has(s._id));
  // SP4 §4a: political margin overlays for playable regions among this corp's states.
  const politicalDocs: PoliticalMetricsDoc[] =
    uniqueStateIds.length > 0
      ? await politicalMetricsCollection(db)
          .find({ _id: { $in: uniqueStateIds } })
          .toArray()
      : [];
  const politicalBaseModifiersByState = new Map(
    politicalDocs.map((doc) => [String(doc._id), buildPoliticalBaseModifiers(doc.values)])
  );
  const ownedInputs = await loadOwnedMetricInputs(db);
  for (const doc of politicalDocs) {
    const owned = ownedInputs.get(String(doc._id));
    if (owned?.countryId === doc.countryId)
      politicalBaseModifiersByState.set(
        String(doc._id),
        ownedPoliticalModifiers(doc.values, owned.observations, owned.countryId, owned.year)
      );
  }
  const stateNameMap = new Map(states.map((s) => [s._id, s.name]));
  const stateResourceCapacityByState = new Map(
    stateResourceCapacityDocs.map((doc) => [doc.stateId, doc.resources])
  );
  const stateCountryMap = new Map(allStates.map((s) => [s._id, s.countryId]));

  const countryIds = [...new Set(states.map((s) => s.countryId))];
  if (corporation.countryOwnerId && !countryIds.includes(corporation.countryOwnerId)) {
    countryIds.push(corporation.countryOwnerId);
  }
  const [federalBudgets, economicModelByCountry] = await Promise.all([
    federalBudgetCollection(db)
      .find(
        { countryId: { $in: countryIds } },
        {
          projection: {
            countryId: 1,
            "economicFactors.inflationRate": 1,
            debtToGdpRatio: 1,
            surplus: 1,
            gdp: 1,
            "taxRates.domesticCorporateTax": 1,
            "taxRates.foreignCorporateTax": 1,
            "taxRates.incomeTaxHigh": 1,
            "taxRates.incomeTax": 1,
            "taxRates.exciseDuty": 1,
            "taxRates.carbonTax": 1,
            "taxRates.resourceWindfallTax": 1,
            "taxRates.digitalServicesTax": 1,
            "taxRates.stampDuty": 1,
            "taxRates.bankLevy": 1,
            // Read by the expropriation-risk and SOE overreach margin terms.
            // Missing from this projection, both maps were always empty and
            // the corp page computed those terms as zero.
            investorConfidence: 1,
            stateOwnershipConcentration: 1,
          },
        }
      )
      .toArray(),
    loadEconomicModelsByCountry(db, countryIds),
  ]);

  const macroByCountry = new Map<string, MacroEconomicValues>(
    federalBudgets.map((b) => [
      b.countryId,
      {
        inflationRate: b.economicFactors?.inflationRate ?? null,
        debtToGdpRatio: b.debtToGdpRatio ?? null,
        surplusToGdpRatio: b.gdp ? (b.surplus ?? 0) / b.gdp : null,
      },
    ])
  );
  // Per-country investor confidence for the expropriation-risk display (spec §12.4
  // feed 1) — same source the turn reads, so display and turn stay aligned.
  const investorConfidenceByCountry = new Map<string, number | undefined>(
    federalBudgets.map((b) => [b.countryId, b.investorConfidence])
  );
  // Per-country SOCI for the SOE overreach term — same source the turn reads.
  const sociByCountry = new Map<string, number>(
    federalBudgets.map((b) => [b.countryId, b.stateOwnershipConcentration ?? 0])
  );

  const stateMetricsMap = new Map<string, StateMetricValues>(
    stateMetricsDocs.map((sm) => [
      String(sm._id),
      {
        fullMetrics: sm,
        unemploymentRate: sm.economic?.unemploymentRate?.value ?? null,
        gridReliability: sm.infrastructure?.powerGridReliability?.value ?? null,
        corruptionIndex: sm.governance?.corruptionIndex?.value ?? null,
        workforceSkill: sm.education?.workforceSkill?.value ?? null,
        crimeRate: sm.publicSafety?.crimeRate?.value ?? null,
        broadbandAccess: sm.infrastructure?.broadbandAccess?.value ?? null,
        roadCondition: sm.infrastructure?.roadCondition?.value ?? null,
        carbonEmissions: sm.environment?.carbonEmissions?.value ?? null,
        costOfLiving: sm.economic?.costOfLiving?.value ?? null,
      },
    ])
  );

  return {
    states,
    uniqueStateIds,
    stateNameMap,
    stateCountryMap,
    stateResourceCapacityByState,
    stateMetricsMap,
    politicalBaseModifiersByState,
    macroByCountry,
    investorConfidenceByCountry,
    sociByCountry,
    economicModelByCountry,
    federalBudgets,
    gameState,
  };
}
