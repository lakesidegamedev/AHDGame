/** Batched, projected capacity observations for funded build advice. */
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";
import type { CommodityType } from "@/lib/constants/commodities";
import { getSectorStrategies } from "./rules/sectorStrategies";
import type { Db } from "mongodb";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { buildDemandProducer } from "./rules/buildDemandProducers";
import { loadLegacyTechContext } from "./techTree/legacyTechContext";
import { getCorporateSectorsCollection } from "@/lib/db/collections/corporateSectors";
import { getCorporationsCollection } from "@/lib/db/collections/corporations";
import { getStatesCollection } from "@/lib/db/collections/states";
import { getGameStateCollection } from "@/lib/db/collections/gameState";

export interface BuildDemandScope {
  commodities: Set<CommodityType>;
  states: Set<string>;
  countries: Set<string>;
}

export async function loadBuildDemandProducers(db: Db, scope?: BuildDemandScope) {
  // Include alternate recipes and both sides of any retool in every industry.
  const types =
    scope &&
    OPERATING_SECTOR_TYPES.filter((type) =>
      getSectorStrategies(type, true).some((strategy) =>
        [...scope.commodities].some((commodity) => (strategy.supply[commodity] ?? 0) > 0)
      )
    );
  const [state, candidates, regions] = await Promise.all([
    (await getGameStateCollection(db)).findOne(
      { _id: "current" },
      {
        projection: {
          currentTurn: 1,
          startingYear: 1,
          sectorTechTreesEnabled: 1,
          preset: 1,
          hardwareInputReliefStartTurn: 1,
        },
      }
    ),
    (await getCorporateSectorsCollection(db))
      .find(types ? { sectorType: { $in: types } } : {}, {
        projection: {
          corporationId: 1,
          stateId: 1,
          countryId: 1,
          sectorType: 1,
          strategyId: 1,
          transitionFromStrategyId: 1,
          transitionStartTurn: 1,
          operatingCapacityUnits: 1,
          capitalStock: 1,
          producedUnits: 1,
          buildQueue: 1,
        },
      })
      .toArray(),
    (await getStatesCollection(db)).find({}, { projection: { _id: 1, countryId: 1 } }).toArray(),
  ]);
  const byRegion = new Map(regions.map((region) => [region._id, region.countryId]));
  const sectors = scope
    ? candidates.filter(
        (s) =>
          scope.states.has(s.stateId) ||
          scope.countries.has(byRegion.get(s.stateId) ?? s.countryId ?? "")
      )
    : candidates;
  const owners =
    state?.sectorTechTreesEnabled && sectors.length > 0
      ? await (
          await getCorporationsCollection(db)
        )
          .find(
            { _id: { $in: sectors.map((s) => s.corporationId) } },
            {
              projection: {
                type: 1,
                unlockedTechNodeIds: 1,
                techDecadeLane: 1,
              },
            }
          )
          .toArray()
      : [];
  const byOwner = new Map(owners.map((owner) => [owner._id.toString(), owner]));
  const preset = resolvePresetIdFromGameState(state);
  const legacyTech = await loadLegacyTechContext(db, {
    startingYear: state?.startingYear,
  });
  return {
    state,
    preset,
    producers: sectors.map((sector) =>
      buildDemandProducer({
        sector,
        owner: byOwner.get(sector.corporationId.toString()),
        countryId: byRegion.get(sector.stateId),
        techEnabled: state?.sectorTechTreesEnabled === true,
        legacyTech,
        turn: state?.currentTurn ?? 0,
        preset,
        hardwareInputReliefStartTurn: state?.hardwareInputReliefStartTurn,
      })
    ),
  };
}
