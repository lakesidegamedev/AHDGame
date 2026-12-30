/**
 * Cross-state extraction opportunity finder.
 *
 * A capacity-bound extraction sector is limited by the deposits in ITS OWN
 * state — output above the state's per-resource capacity is clamped. Globally
 * the resource may be abundant (idle deposits sit unmined in other states), so
 * the honest fix is to point the player at where the resource actually has room
 * to grow, rather than silently relaxing the (correct) local clamp.
 *
 * This is a READ-ONLY guidance query: for each binding resource, rank other
 * states by free headroom (capacity − total desired output across that state's
 * extraction sectors). No economy state is written or changed.
 */
import { loadExtractionRevenueAnchorOf } from "@/lib/extraction/revenueAnchor";
import type { Db } from "mongodb";
import type { CorporateSector } from "@/lib/db/types/corporation";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { StateResourceCapacity } from "@/lib/db/types/stateResourceCapacity";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { EXTRACTABLE_RESOURCES } from "@/lib/constants/commodities";
import type { ExtractableResource } from "@/lib/constants/commodities";
import { extractionDesiredUnits } from "@/lib/extraction/capacityHaircut";
import { loadWorldEraUnitScale, loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { getExtractionOutputScaleEnabled } from "@/lib/market/featureFlag";
import {
  extractionRebalanceShare,
  slidingDepositCapacity,
} from "@/lib/extraction/rules/extractionRebalance";
import { extractionCapacityRebased } from "@/lib/extraction/rules/extractionCapacityRebase";
import {
  getSeededStateResources,
  loadSharedSlidingDepositRuntimeInputs,
} from "@/lib/extraction/slidingDepositContext";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";

export interface OpportunityState {
  stateId: string;
  countryId: string;
  capacity: number;
  desired: number;
  headroom: number;
}

export interface ResourceOpportunity {
  resource: ExtractableResource;
  states: OpportunityState[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * For each of `resources`, return up to `limit` other states (excluding
 * `excludeStateId`) with the most free capacity for that resource. Desired
 * output per state uses the same ledger-unit formula as the capacity clamp.
 */
export async function computeResourceOpportunities(
  db: Db,
  resources: ExtractableResource[],
  excludeStateId: string,
  limit = 3,
  currentTurn?: number
): Promise<ResourceOpportunity[]> {
  if (resources.length === 0) return [];

  const [capDocs, extractionSectors, states, eraUnitScale, gameConfig] = await Promise.all([
    stateResourceCapacityCollection(db)
      .find({}, { projection: { stateId: 1, resources: 1 } })
      .toArray(),
    corporateSectorsCollection(db)
      .find(
        { sectorType: "extraction" },
        {
          projection: {
            stateId: 1,
            revenue: 1,
            strategyId: 1,
            corporationId: 1,
            countryId: 1,
            extractionRebalanceBasisAppliedTurn: 1,
          },
        }
      )
      .toArray(),
    statesCollection<{ _id: string; countryId: string }>(db)
      .find({}, { projection: { _id: 1, countryId: 1 } })
      .toArray(),
    loadWorldEraUnitScale(db),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          extractionOutputScaleEnabled: 1,
          producerExtractionRebalanceStage: 1,
          producerExtractionRebalanceStartTurn: 1,
          producerExtractionCapacityRebasedTurn: 1,
        },
      }
    ),
  ]);
  const extractionOutputScaleEnabled = await getExtractionOutputScaleEnabled(gameConfig);
  const rebalanceShare =
    typeof currentTurn === "number" && Number.isFinite(currentTurn)
      ? extractionRebalanceShare(
          gameConfig?.producerExtractionRebalanceStage,
          gameConfig?.producerExtractionRebalanceStartTurn,
          currentTurn
        )
      : extractionRebalanceShare(
          gameConfig?.producerExtractionRebalanceStage,
          gameConfig?.producerExtractionRebalanceStartTurn,
          0
        );
  const revenueAnchorOf = await loadExtractionRevenueAnchorOf(db, extractionSectors);
  const preset = rebalanceShare > 0 ? await loadWorldPreset(db).catch(() => "") : "";
  const slidingRuntime =
    rebalanceShare > 0
      ? await loadSharedSlidingDepositRuntimeInputs(db, preset, currentTurn).catch(() => null)
      : null;

  const countryByState = new Map(states.map((s) => [s._id, s.countryId]));

  // desired[stateId][resource] — total unconstrained revenue-based output that
  // every extraction sector in the state wants on the supply ledger's unit basis.
  const desiredByState = new Map<string, Partial<Record<ExtractableResource, number>>>();
  for (const sector of extractionSectors) {
    const strat =
      SECTOR_STRATEGIES["extraction"]?.find((st) => st.id === (sector.strategyId ?? "standard")) ??
      SECTOR_STRATEGIES["extraction"]?.[0];
    const supplyRates = (strat?.supply ?? {}) as Partial<Record<string, number>>;
    const forState = desiredByState.get(sector.stateId) ?? {};
    for (const resource of EXTRACTABLE_RESOURCES) {
      const rate = supplyRates[resource] ?? 0;
      if (rate <= 0) continue;
      const output = extractionDesiredUnits(
        revenueAnchorOf(sector),
        rate,
        resource,
        eraUnitScale,
        extractionOutputScaleEnabled,
        rebalanceShare,
        extractionCapacityRebased(gameConfig, sector)
      );
      forState[resource] = (forState[resource] ?? 0) + output;
    }
    desiredByState.set(sector.stateId, forState);
  }

  const result: ResourceOpportunity[] = [];
  for (const resource of resources) {
    const opportunities: OpportunityState[] = [];
    for (const capDoc of capDocs) {
      if (capDoc.stateId === excludeStateId) continue;
      const rawCapacity = capDoc.resources?.[resource] ?? 0;
      const countryId = countryByState.get(capDoc.stateId);
      if (!countryId) continue;
      const seededCapacity =
        rebalanceShare > 0
          ? getSeededStateResources(countryId, capDoc.stateId, preset)?.[resource]
          : undefined;
      const capacity =
        rawCapacity > 0
          ? slidingDepositCapacity({
              storedCapacity: rawCapacity,
              seededCapacity,
              resource,
              rebalanceShare,
              econScale: slidingRuntime?.econScaleByCountry.get(countryId) ?? 0,
              marketHeatMultiplier: slidingRuntime?.marketHeatByResource[resource],
            })
          : 0;
      if (capacity <= 0) continue;
      const desired = desiredByState.get(capDoc.stateId)?.[resource] ?? 0;
      const headroom = capacity - desired;
      if (headroom <= 0) continue;
      opportunities.push({
        stateId: capDoc.stateId,
        countryId,
        capacity: round2(capacity),
        desired: round2(desired),
        headroom: round2(headroom),
      });
    }
    if (opportunities.length === 0) continue;
    opportunities.sort((a, b) => b.headroom - a.headroom);
    result.push({ resource, states: opportunities.slice(0, limit) });
  }
  return result;
}
