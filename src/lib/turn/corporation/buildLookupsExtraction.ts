/** Extraction capacity, portfolio and freight lookups for the corporation turn. */
/** Extraction capacity, portfolio and freight lookups for the corporation turn. */
import type {
  CorporateSector,
  Corporation,
  StateResourceCapacity,
  Bond,
  State,
} from "@/lib/db/types";
import type { Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  type ExtractableResource,
  eraScaledBasePrices,
  EXTRACTABLE_RESOURCES,
  SECTOR_SUPPLY,
} from "@/lib/constants/commodities";

import {
  buildDepositMarketHeatByResource,
  effectiveExtractionOutputScale,
  resolveLiveExtractionRebalanceShare,
  scaleCapacityDocForRebalance,
} from "@/lib/extraction/rules/extractionRebalance";
import {
  effectiveExtractionResourceSupplyScale,
  extractionCapacityRebased,
} from "@/lib/extraction/rules/extractionCapacityRebase";
import { buildSlidingDepositContextForState } from "@/lib/extraction/slidingDepositContext";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { getExtractionOutputScaleEnabled } from "@/lib/market/featureFlag";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { extractionRevenueAnchorOf } from "@/lib/extraction/revenueAnchor";
import {
  getExtractionContractsCollection,
  activeExtractionContractFilter,
} from "@/lib/db/collections/extractionContracts";
import {
  type ExtractionSectorInput,
  availableResourceGrantShare,
  fullOutputMultipliers,
  computeExtractionCapacityMultipliers,
} from "@/lib/turn/extraction/extractionCapacity";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import { activeCapacityFraction } from "@/lib/corporations/investment/rules";
import { depletedCapacityDoc, extractionOpeningDoc } from "@/lib/extraction/depletion";
import {
  haircutScarcityRelief,
  limitExtractionUtilizationRise,
  scarcityReliefCappedUtilization,
} from "@/lib/extraction/capacityHaircut";
import {
  buildImfPrincipalAnchorByLenderCorpId,
  buildBondAndImfPortfolioAnchorByCorpId,
  buildCrossCorpStockHoldingsByHolderCorpId,
  buildPortfolioAnchorValueByCorpId,
} from "@/lib/corporations/portfolioAnchorValuation";
import type { FtaCoverage } from "@/lib/tariffs/ftaOverrides";
import type { Crisis } from "@/lib/db/types/crisis";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { buildDisasterEffectsByState } from "@/lib/crises/disasterMarginPenalty";
import { loadWarOutputCuts } from "@/lib/military/warOutput";
import { loadScarOutputEntries } from "@/lib/crises/scarOutput";
import { LEVEL_SCAR_KINDS, scarOutputPoints } from "@/lib/crises/v2/scars";
import { resolveGameYear } from "@/lib/era/era";
import { climateProfileForStartingYear } from "@/lib/crises/rules/climateFeedback";
import type { CorporationLookups } from "./types";
import type { ClimateFeedbackState } from "@/lib/crises/climateTurn";
import {
  loadTransitionPolicies,
  summarisePowerFleet,
  renewablesReliabilityEntries,
} from "@/lib/energyTransition/policies";
import {
  climateExposureFromTags,
  climateEffectEntries,
  energyDemandMultiplier,
} from "@/lib/crises/rules/climateEffects";
import { getClimateExposureTags } from "@/lib/crises/regionHazards";
import { loadCabinetGameplayEffects } from "@/lib/resetCabinet/loadGameplayEffects";

import {
  applyCabinetPoliticalInputs,
  cabinetEffectsForRegion,
} from "@/lib/resetCabinet/rules/gameplay";
import { buildPoliticalBaseModifiers } from "@/lib/politicalLegislation/marginAdapter";
import { RESET_V2_COUNTRIES, resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import type { ResetMetricSnapshot } from "@/lib/resetMetrics/rules/snapshot";
import {
  RESET_MODIFIER_BOARD_PROJECTION,
  loadResetApprovalModifiers,
} from "@/lib/resetMetrics/loadApprovalModifiers";
import {
  ownedPoliticalModifiers,
  ownedPoliticalValues,
} from "@/lib/resetMetrics/rules/ownedInputs";
import { HOUSING_BURDEN_INCOME_SHARE } from "@/lib/resetMetrics/rules/housing";
import type { ResetMetricConsumerSignals } from "@/lib/market/producerMarket/rules/minimumWageDemandRules";
import { evaluateModifiers } from "@/lib/utils/approvalModifiers";
import { buildFlatMetrics } from "@/lib/utils/governmentApproval";
import { computeRegionalConditionMargin } from "@/lib/states/conditions/marginEffects";
import type { WithId } from "mongodb";
import type { StateMetrics } from "@/lib/db/types";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { crisesCollection } from "@/lib/db/repositories/crises";
import { getFrontierRacesCollection } from "@/lib/db/collections/frontierRaces";
import { researchClimateByCountry } from "@/lib/corporations/rules/researchClimate";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { resetMetricSnapshotsCollection } from "@/lib/db/repositories/resetMetricSnapshots";
import { climateFeedbackStateCollection } from "@/lib/db/repositories/climateFeedbackState";
import { resolveSectorLawMarginPp } from "./lawLeverLookups";

const BASE_EXTRACTION_RATES = new Map(
  (SECTOR_SUPPLY.extraction ?? []).map(({ commodity, rate }) => [commodity, rate] as const)
);

const ACTIVE_CRISIS_PROJECTION = {
  scope: 1,
  countryIds: 1,
  regionIds: 1,
  effects: 1,
  startTurn: 1,
  durationTurns: 1,
  "v2Output.productionCuts": 1,
} as const;

/** Only the fields capacity allocation reads off an active contract. */
const ACTIVE_EXTRACTION_CONTRACT_PROJECTION = {
  stateId: 1,
  corporationId: 1,
  resource: 1,
  share: 1,
  grantedBy: 1,
} as const;

async function loadRegionalApprovalModifiers(
  db: Db,
  gameState: import("@/lib/db/types").GameState | null,
  states: readonly { _id: unknown; countryId?: string }[],
  resetBoards: readonly ResetMetricSnapshot[],
  cabinetEffects: Awaited<ReturnType<typeof loadCabinetGameplayEffects>>
) {
  const resetCountries = RESET_V2_COUNTRIES.filter(
    (country) => resetSystemVersionsForCountry(gameState, RESET_V2_READY, country).metrics === "v2"
  );
  const stateIdsByCountry = new Map<string, string[]>();
  if (resetCountries.length > 0) {
    for (const { _id, countryId } of states) {
      const stateId = String(_id);
      if (!countryId || NATIONAL_SCOPE_IDS.has(stateId)) continue;
      const stateIds = stateIdsByCountry.get(countryId);
      if (stateIds) stateIds.push(stateId);
      else stateIdsByCountry.set(countryId, [stateId]);
    }
  }
  return new Map(
    await Promise.all(
      resetCountries.map(
        async (country) =>
          [
            country,
            await loadResetApprovalModifiers(
              db,
              country,
              stateIdsByCountry.get(country) ?? [],
              gameState,
              undefined,
              resetBoards,
              cabinetEffects,
              { modifiersOnly: true }
            ),
          ] as const
      )
    )
  );
}

function startPoliticalLookupReads(
  db: Db,
  gameState: import("@/lib/db/types").GameState | null,
  productionTurn: number | undefined,
  states: Promise<readonly { _id: unknown; countryId?: string }[]>
) {
  const resetCountries = RESET_V2_COUNTRIES.filter(
    (country) => resetSystemVersionsForCountry(gameState, RESET_V2_READY, country).metrics === "v2"
  );
  const resetBoards =
    resetCountries.length > 0
      ? resetMetricSnapshotsCollection<ResetMetricSnapshot>(db)
          .find(
            { worldId: gameState!.resetWorldId, countryId: { $in: resetCountries } },
            { projection: RESET_MODIFIER_BOARD_PROJECTION }
          )
          .toArray()
      : Promise.resolve([] as ResetMetricSnapshot[]);
  const cabinetEffects = loadCabinetGameplayEffects(db, gameState, productionTurn);
  const politicalReads = Promise.all([
    cabinetEffects,
    politicalMetricsCollection(db)
      .find({}, { projection: { countryId: 1, values: 1 } })
      .toArray(),
    resetBoards,
    getFrontierRacesCollection(db)
      .find({ winner: { $exists: true } }, { projection: { "winner.key": 1 } })
      .toArray(),
  ]);
  const resetConditions = Promise.all([states, resetBoards, cabinetEffects]).then(
    ([regions, boards, cabinet]) =>
      loadRegionalApprovalModifiers(db, gameState, regions, boards, cabinet)
  );
  void politicalReads.catch(() => {});
  void resetConditions.catch(() => {});
  return { politicalReads, resetConditions };
}

export function startExtractionIndependentReads(
  db: Db,
  gameState: import("@/lib/db/types").GameState | null,
  productionTurn: number | undefined,
  scarTurn: number,
  extractionOutputScaleEnabled: boolean | undefined,
  states: Promise<readonly { _id: unknown; countryId?: string }[]>
) {
  const climateProfile = climateProfileForStartingYear(gameState?.startingYear);
  return {
    outputScaleEnabled:
      extractionOutputScaleEnabled === undefined
        ? gameConfigCollection(db)
            .findOne({ _id: "default" }, { projection: { extractionOutputScaleEnabled: 1 } })
            .then(getExtractionOutputScaleEnabled)
        : Promise.resolve(extractionOutputScaleEnabled),
    activeContracts: getExtractionContractsCollection(db).then((collection) =>
      collection
        .find(activeExtractionContractFilter(), {
          projection: ACTIVE_EXTRACTION_CONTRACT_PROJECTION,
        })
        .toArray()
    ),
    disasterCrises: crisesCollection(db)
      .find({ status: "active" }, { projection: ACTIVE_CRISIS_PROJECTION })
      .toArray(),
    warCuts: loadWarOutputCuts(db),
    scarRows: crisesCollection(db)
      .find({ scarsHealUntil: { $gte: scarTurn } }, { projection: { "v2.scars": 1 } })
      .toArray(),
    climateReads: climateProfile.broaderEffects
      ? Promise.all([
          climateFeedbackStateCollection<ClimateFeedbackState>(db).findOne(
            { _id: "world" },
            { projection: { pressure: 1 } }
          ),
          loadTransitionPolicies(db),
        ])
      : Promise.resolve(null),
    ...startPoliticalLookupReads(db, gameState, productionTurn, states),
  };
}

type ExtractionIndependentReads = ReturnType<typeof startExtractionIndependentReads>;

function scarEntriesFromRows(
  rows: Awaited<ExtractionIndependentReads["scarRows"]>,
  turn: number,
  stateIdsByCountry: ReadonlyMap<string, readonly string[]>
) {
  const result = new Map<
    string,
    import("@/lib/crises/disasterMarginPenalty").DisasterEffectEntry[]
  >();
  for (const crisis of rows)
    for (const scar of crisis.v2?.scars ?? []) {
      if (!LEVEL_SCAR_KINDS.has(scar.kind)) continue;
      const points = scarOutputPoints(scar, turn);
      if (points >= 0) continue;
      for (const stateId of stateIdsByCountry.get(scar.targetId) ?? [scar.targetId]) {
        const list = result.get(stateId) ?? [];
        list.push({
          value: points,
          startTurn: scar.createdTurn,
          durationTurns: 0,
          sectorType: scar.sectorType ?? null,
          strategyId: null,
          physicality: "physical",
          persistent: true,
        });
        result.set(stateId, list);
      }
    }
  return result;
}

/** Builds extraction capacity utilisation, corporate portfolio values and the remaining per-corporation lookups. */
export async function buildExtractionAndPortfolioLookups({
  allSectors,
  options,
  db,
  eraUnitScale,
  corpById,
  exchangeRatesByCurrency,
  stateResourceCapacityDocs,
  globalCommodityBalances,
  corporations,
  bondsHeldByCorpId,
  ftaCoverage,
  states,
  allStateMetrics,
  extractionRebalanceConfig,
  econScaleByCountry,
  worldPreset,
  lawLeversByCountry,
  lawLeversByState,
  gameState: preloadedGameState,
  preloadedReads,
}: {
  allSectors: WithId<CorporateSector>[];
  options:
    | {
        omitBuildQueue?: boolean;
        plantsEnabled?: boolean;
        explicitPlantCostsEnabled?: boolean;
        productionTurn?: number;
        moneyWiringEnabled?: boolean;
        productLinesV2Enabled?: boolean;
        mediaProductSlatesEnabled?: boolean;
        canonicalFreightBillingEnabled?: boolean;
        mediaEditorialEnabled?: boolean;
        politicalMediaMarketEnabled?: boolean;
      }
    | undefined;
  db: Db;
  gameState?: import("@/lib/db/types").GameState | null;
  preloadedReads?: ExtractionIndependentReads;
  eraUnitScale: number;
  corpById: Map<string, WithId<Corporation>>;
  exchangeRatesByCurrency: Map<CurrencyCode, number>;
  stateResourceCapacityDocs: WithId<StateResourceCapacity>[];
  globalCommodityBalances: Map<
    | "steel"
    | "electronics"
    | "energy"
    | "chemicals"
    | "pharmaceuticals"
    | "fertilizers"
    | "food"
    | "building_materials"
    | "construction_services"
    | "healthcare_services"
    | "real_estate_services"
    | "software"
    | "financial_services"
    | "advertising"
    | "vehicles"
    | "retail"
    | "freight"
    | "consulting_services"
    | "iron"
    | "coal"
    | "oil"
    | "rare_earth"
    | "timber"
    | "natural_gas"
    | "ordnance"
    | "plastics"
    | "network_services"
    | "consumer_goods",
    { supply: number; demand: number }
  >;
  corporations: WithId<Corporation>[];
  bondsHeldByCorpId: Map<string, { bond: Bond; units: number }[]>;
  ftaCoverage: FtaCoverage;
  states: WithId<State>[];
  allStateMetrics: StateMetrics[];
  extractionRebalanceConfig?: {
    producerExtractionRebalanceStage?: number | null;
    producerExtractionRebalanceStartTurn?: number | null;
    producerExtractionCapacityRebasedTurn?: number | null;
  } | null;
  econScaleByCountry?: ReadonlyMap<string, number> | null;
  worldPreset?: string;
  lawLeversByCountry?: CorporationLookups["lawLeversByCountry"];
  lawLeversByState?: CorporationLookups["lawLeversByState"];
}) {
  const extractionSectors = allSectors.filter((s) => s.sectorType === "extraction");
  const extractionCapacityUtilBySector = new Map<
    string,
    {
      utilization: number;
      bindingResource: ExtractableResource | null;
      grantedShare?: number;
    }
  >();
  if (extractionSectors.length > 0) {
    const capacityTurn = options?.productionTurn ?? (await getCurrentTurn(db));
    // Mirror the supply-ledger input exactly (commodityPriceTurn): the
    // extraction output-scale flag gates the per-resource boost, and the
    // ₳↔unit conversion runs on this world's ERA base-price table. The
    // previous modern-table figure here was 70-174x smaller than what the
    // ledger books on a 1953 world, so this clamp rationed against a
    // fraction of the sector's real desired output and never bound.
    const extractionStateIdSet = new Set<string>();
    for (const s of extractionSectors) extractionStateIdSet.add(s.stateId);
    const [extractionOutputScaleEnabled, activeContracts] = await Promise.all([
      preloadedReads?.outputScaleEnabled ?? getExtractionOutputScaleEnabled(),
      preloadedReads
        ? preloadedReads.activeContracts.then((contracts) =>
            contracts.filter((contract) => extractionStateIdSet.has(contract.stateId))
          )
        : getExtractionContractsCollection(db).then((collection) =>
            collection
              .find(
                {
                  stateId: { $in: [...extractionStateIdSet] },
                  ...activeExtractionContractFilter(),
                },
                { projection: ACTIVE_EXTRACTION_CONTRACT_PROJECTION }
              )
              .toArray()
          ),
    ]);
    const extractionRebalanceShare = resolveLiveExtractionRebalanceShare(
      extractionRebalanceConfig,
      capacityTurn
    );
    const extractionBasePrices = eraScaledBasePrices(eraUnitScale);
    // The ledger anchor-normalizes revenue before dividing by ₳ base prices
    // (buildSectorRows); this clamp must too, or a non-USD miner's desired
    // output is inflated by its exchange rate and it reads as far over its
    // deposit (live: 46 mines, mostly yen, lira and peseta).
    const extractionRevenueAnchor = extractionRevenueAnchorOf(corpById, exchangeRatesByCurrency);
    // Resolve each extraction sector's effective supply rates once, then reuse
    // them for both the capacity clamp input and the revenue-weighted utilization.
    const ratesBySector = new Map<string, Partial<Record<ExtractableResource, number>>>();
    const outputUnitsBySector = new Map<string, Partial<Record<ExtractableResource, number>>>();
    const priorUtilizationBySector = new Map<string, number | undefined>();
    const extractionInputs: ExtractionSectorInput[] = extractionSectors.map((sector) => {
      const hasStrategy = sector.strategyId && sector.strategyId !== "standard";
      const strategyRates =
        hasStrategy || sector.transitionFromStrategyId
          ? getEffectiveStrategyRates(
              "extraction",
              sector.strategyId ?? "standard",
              sector.transitionFromStrategyId,
              sector.transitionStartTurn,
              capacityTurn
            )
          : null;
      const rates: Partial<Record<ExtractableResource, number>> = {};
      const revenueBasedOutput: Partial<Record<ExtractableResource, number>> = {};
      for (const resource of EXTRACTABLE_RESOURCES) {
        const rate = strategyRates
          ? (strategyRates.supply[resource] ?? 0)
          : (BASE_EXTRACTION_RATES.get(resource) ?? 0);
        if (rate > 0) {
          rates[resource] = rate;
          // Identical expression to the ledger path: revenue x rate x
          // per-resource output scale, over the era-scaled base price. At
          // eraUnitScale 1 the table IS COMMODITY_BASE_PRICES and the scale
          // follows the same config flag as the ledger, so modern worlds are
          // unchanged whenever the ledger is.
          revenueBasedOutput[resource] =
            (extractionRevenueAnchor(sector) *
              rate *
              effectiveExtractionOutputScale(
                resource,
                extractionOutputScaleEnabled,
                extractionRebalanceShare
              ) *
              effectiveExtractionResourceSupplyScale(
                resource,
                extractionRebalanceShare,
                extractionCapacityRebased(extractionRebalanceConfig, sector)
              )) /
            extractionBasePrices[resource];
        }
      }
      const sectorId = sector._id.toString();
      ratesBySector.set(sectorId, rates);
      outputUnitsBySector.set(sectorId, revenueBasedOutput);
      priorUtilizationBySector.set(sectorId, sector.capacityUtilization);
      // Plants: parked or mothballed capacity digs nothing, so it does
      // not claim a share of the deposit. This turn's demand throttle is not
      // known yet here; the ledger caps at real output.
      let plantOutputCap: ExtractionSectorInput["plantOutputCap"];
      if (options?.plantsEnabled === true) {
        const active = activeCapacityFraction(sector);
        plantOutputCap = {};
        for (const [resource, units] of Object.entries(revenueBasedOutput) as [
          ExtractableResource,
          number,
        ][]) {
          plantOutputCap[resource] = units * active;
        }
      }
      return {
        sectorId,
        stateId: sector.stateId,
        corporationId: sector.corporationId,
        revenueBasedOutput,
        ...(plantOutputCap ? { plantOutputCap } : {}),
      };
    });
    // P3b: under plants the corp phase rations against the DEPLETION-ADJUSTED
    // ceiling, matching what commodityPriceTurn books the extraction against.
    // Without this the sector's revenue-side utilization and the world's supply
    // ledger would disagree about how much ore is left. Below plants the raw
    // docs are used, byte-identically.
    // Utilization below stays a share of FULL output (the plants hard-min
    // divides it by the active fraction), so capped grants are re-expressed.
    const stateCountryById = new Map(states.map((s) => [String(s._id), s.countryId]));
    const marketHeatByResource =
      extractionRebalanceShare > 0
        ? buildDepositMarketHeatByResource(globalCommodityBalances)
        : undefined;
    const scaledCapacityDocs =
      extractionRebalanceShare > 0
        ? stateResourceCapacityDocs.map((doc) =>
            scaleCapacityDocForRebalance(
              doc,
              extractionRebalanceShare,
              buildSlidingDepositContextForState({
                countryId: doc.countryId ?? stateCountryById.get(doc.stateId),
                stateId: doc.stateId,
                preset: worldPreset,
                econScaleByCountry,
                marketHeatByResource,
              })
            )
          )
        : stateResourceCapacityDocs;
    const capacityDocsForMultipliers =
      options?.plantsEnabled === true
        ? scaledCapacityDocs.map((doc) =>
            depletedCapacityDoc(extractionOpeningDoc(doc, capacityTurn))
          )
        : scaledCapacityDocs;
    const multipliers = fullOutputMultipliers(
      extractionInputs,
      computeExtractionCapacityMultipliers(
        extractionInputs,
        activeContracts,
        capacityDocsForMultipliers
      )
    );
    // Same presence test as the producer's yield filter (raw state capacity
    // docs): a resource the state has no deposit for is not in the recipe mix.
    const capacityResourcesByState = new Map(
      stateResourceCapacityDocs.map((doc) => [doc.stateId, doc.resources])
    );
    const stateIdBySector = new Map(extractionInputs.map((s) => [s.sectorId, s.stateId]));
    // Scarcity relief: lift the haircut off resources in global shortage
    // (lagged balances : same one-turn lag as every market input) so the
    // haircut stops taxing exactly the extraction the economy is short of.
    const reliefByResource: Partial<Record<ExtractableResource, number>> = {};
    for (const resource of EXTRACTABLE_RESOURCES) {
      const bal = globalCommodityBalances.get(resource);
      const relief = haircutScarcityRelief(bal?.supply, bal?.demand);
      if (relief > 0) reliefByResource[resource] = relief;
    }
    for (const [sectorId, rates] of ratesBySector) {
      // Relief is capped at the raw capacity ratio over the CORRECTED
      // desired-output units: a sector whose desired output exceeds its
      // state's deposit ceiling cannot have the haircut lifted past what
      // those deposits can actually yield. A rise eases in from last turn's
      // persisted reading; a fall applies at once.
      const limited = limitExtractionUtilizationRise(
        scarcityReliefCappedUtilization(
          rates,
          multipliers.get(sectorId),
          reliefByResource,
          outputUnitsBySector.get(sectorId)
        ),
        priorUtilizationBySector.get(sectorId)
      );
      const stateResources = capacityResourcesByState.get(stateIdBySector.get(sectorId) ?? "");
      const grantedShare = availableResourceGrantShare(
        outputUnitsBySector.get(sectorId),
        multipliers.get(sectorId),
        (resource) => stateResources == null || (stateResources[resource] ?? 0) > 0
      );
      extractionCapacityUtilBySector.set(sectorId, { ...limited, grantedShare });
    }
  }

  const imfPrincipalAnchorByLenderCorpId = buildImfPrincipalAnchorByLenderCorpId(
    corporations,
    exchangeRatesByCurrency
  );
  const bondAndImfPortfolioAnchorByCorpId = buildBondAndImfPortfolioAnchorByCorpId(
    bondsHeldByCorpId,
    imfPrincipalAnchorByLenderCorpId,
    exchangeRatesByCurrency
  );
  const crossCorpStockHoldingsByHolderCorpId =
    buildCrossCorpStockHoldingsByHolderCorpId(corporations);
  const portfolioAnchorValueByCorpId = buildPortfolioAnchorValueByCorpId(
    corporations,
    bondsHeldByCorpId,
    imfPrincipalAnchorByLenderCorpId,
    exchangeRatesByCurrency,
    { bondAndImfPortfolioAnchorByCorpId, crossCorpStockHoldingsByHolderCorpId }
  );

  // Active crisis decay margin effects indexed by stateId. One batched query;
  // no per-sector reads. Covers ALL active crises (auto-spawned disasters,
  // auto-crises, and admin-created crises) that carry a decay `profitMargin`
  // effect with a non-null `durationTurns`. The scope-aware resolver expands a
  // crisis to its affected states: global → every real state, country → that
  // country's states, region → its `regionIds`. So an economic crisis (Pandemic,
  // Recession, …) hits every corp in scope, not just region disasters.
  const realStateIds: string[] = [];
  const stateIdsByCountry = new Map<string, string[]>();
  for (const s of states) {
    const id = String(s._id);
    if (NATIONAL_SCOPE_IDS.has(id)) continue;
    realStateIds.push(id);
    const arr = stateIdsByCountry.get(s.countryId) ?? [];
    arr.push(id);
    stateIdsByCountry.set(s.countryId, arr);
  }
  const resolveCrisisStateIds = (
    c: Pick<Crisis, "scope" | "countryIds" | "regionIds">
  ): readonly string[] =>
    c.scope === "global"
      ? realStateIds
      : c.scope === "country"
        ? c.countryIds.flatMap((cid) => stateIdsByCountry.get(cid) ?? [])
        : c.regionIds;
  const [disasterCrises, warCuts, scarEntries, gameState] = await Promise.all([
    preloadedReads?.disasterCrises ??
      crisesCollection(db)
        .find({ status: "active" }, { projection: ACTIVE_CRISIS_PROJECTION })
        .toArray(),
    preloadedReads?.warCuts ?? loadWarOutputCuts(db),
    (async () =>
      preloadedReads
        ? scarEntriesFromRows(
            await preloadedReads.scarRows,
            options?.productionTurn ?? preloadedGameState?.currentTurn ?? 0,
            stateIdsByCountry
          )
        : loadScarOutputEntries(
            db,
            options?.productionTurn ?? (await getCurrentTurn(db)),
            stateIdsByCountry
          ))(),
    preloadedGameState !== undefined
      ? Promise.resolve(preloadedGameState)
      : gameStateCollection(db).findOne(
          { _id: "current" },
          {
            projection: {
              preset: 1,
              hardwareInputReliefStartTurn: 1,
              stockHoldingTaxStartTurn: 1,
              passThroughOwnerTaxStartTurn: 1,
              nppCeoPayStartTurn: 1,
              currentYear: 1,
              currentTurn: 1,
              startingYear: 1,
              resetWorldId: 1,
              resetVersionSeeds: 1,
              metricsSystemVersion: 1,
              cabinetSystemVersion: 1,
              isProcessing: 1,
              processingKind: 1,
              processingTargetTurn: 1,
            },
          }
        ),
  ]);
  const climateProfile = climateProfileForStartingYear(gameState?.startingYear);
  const climateReads =
    preloadedReads?.climateReads ??
    (climateProfile.broaderEffects
      ? Promise.all([
          climateFeedbackStateCollection<ClimateFeedbackState>(db).findOne(
            { _id: "world" },
            { projection: { pressure: 1 } }
          ),
          loadTransitionPolicies(db),
        ])
      : Promise.resolve(null));
  const { politicalReads, resetConditions: resetConditionsRead } =
    preloadedReads ??
    startPoliticalLookupReads(
      db,
      gameState,
      options?.productionTurn,
      Promise.resolve(states.length > 0 ? states : allStateMetrics)
    );
  const activeDisasterEffectsByState = buildDisasterEffectsByState(
    [...disasterCrises, ...warCuts],
    resolveCrisisStateIds
  );
  for (const [stateId, entries] of scarEntries) {
    activeDisasterEffectsByState.set(stateId, [
      ...(activeDisasterEffectsByState.get(stateId) ?? []),
      ...entries,
    ]);
  }

  // Live year for era-aware regional-condition margins; null while the flag is off.
  const eraYear = gameState ? resolveGameYear(gameState) : null;

  // Standing climate effects for worlds that opt in (the 2027 world): farm
  // yield loss and insurance premiums ride the disaster-effect channel, and
  // heat lifts household energy demand. One extra read, only when opted in.
  const climateEnergyDemandByState = new Map<string, number>();
  let energyTransition: CorporationLookups["energyTransition"];
  if (climateProfile.broaderEffects) {
    const [climate, transitionPolicyByCountry] = (await climateReads)!;
    // Energy transition (same opt-in): climate laws and the national clean
    // share price each sector's inputs in sectorTurn; renewables without
    // firming lose output through the disaster-effect channel below.
    const fleet = summarisePowerFleet(allSectors);
    energyTransition = {
      // broaderEffects is only on for a world with a known starting year.
      startingYear: gameState?.startingYear ?? 0,
      policyByCountry: transitionPolicyByCountry,
      cleanShareByCountry: fleet.cleanShareByCountry,
    };
    for (const [stateId, penalty] of fleet.renewablesPenaltyByState)
      activeDisasterEffectsByState.set(stateId, [
        ...(activeDisasterEffectsByState.get(stateId) ?? []),
        ...renewablesReliabilityEntries(penalty),
      ]);
    const pressure = climate?.pressure ?? climateProfile.startingPressure;
    for (const s of states) {
      const id = String(s._id);
      if (NATIONAL_SCOPE_IDS.has(id)) continue;
      const exposure = climateExposureFromTags(getClimateExposureTags(s.countryId, id));
      const farmSupportPp =
        lawLeversByCountry || lawLeversByState
          ? resolveSectorLawMarginPp(
              "agriculture",
              null,
              lawLeversByCountry?.get(s.countryId),
              lawLeversByState?.get(id)
            ).agriculturePp
          : 0;
      const entries = climateEffectEntries(pressure, exposure, farmSupportPp);
      if (entries.length > 0)
        activeDisasterEffectsByState.set(id, [
          ...(activeDisasterEffectsByState.get(id) ?? []),
          ...entries,
        ]);
      const energy = energyDemandMultiplier(pressure, exposure);
      if (energy !== 1) climateEnergyDemandByState.set(id, energy);
    }
  }

  // SP4 §4a: political margin overlays for playable regions : the sector-margin
  // engine resolves demolished political signals from these instead of the
  // (stripped) stateMetrics docs. One batch read, one map per region.
  const [cabinetEffects, politicalRows, resetBoards, wonRaces] = await politicalReads;
  const politicalBaseModifiersByState = new Map<
    string,
    ReturnType<typeof buildPoliticalBaseModifiers>
  >();
  const politicalBoardByState = new Map<string, (typeof politicalRows)[number]["values"]>();
  const politicalById = new Map<
    string,
    { countryId: string; values: (typeof politicalRows)[number]["values"] }
  >();
  for (const doc of politicalRows) {
    const id = String(doc._id);
    const values = applyCabinetPoliticalInputs(
      doc.values,
      cabinetEffectsForRegion(cabinetEffects, doc.countryId, id)
    );
    politicalBaseModifiersByState.set(id, buildPoliticalBaseModifiers(values));
    politicalBoardByState.set(id, values);
    politicalById.set(id, { countryId: doc.countryId, values });
  }
  const nationalEnergySecurityByCountry = new Map<
    string,
    ResetMetricSnapshot["observations"][string]
  >();
  for (const board of resetBoards) {
    if (board.scope === "national" && board.observations?.["58"]) {
      nationalEnergySecurityByCountry.set(board.countryId, board.observations["58"]);
    }
  }
  const resetMetricConsumerSignalsByState = new Map<string, ResetMetricConsumerSignals>();
  for (const board of resetBoards) {
    if (board.scope !== "regional" || !board.regionId) continue;
    const obs = board.observations;
    const signals: ResetMetricConsumerSignals = {};
    const cov = obs?.["16"]?.value;
    if (typeof cov === "number" && Number.isFinite(cov)) signals.coverageRate = cov;
    const housingObs = obs?.["24"];
    const rawHousing = housingObs?.value;
    if (typeof rawHousing === "number" && Number.isFinite(rawHousing)) {
      if (housingObs?.definitionVersion === 2) {
        if (housingObs.unit === "% disposable income spent on housing") {
          signals.housingCostBurden = rawHousing / HOUSING_BURDEN_INCOME_SHARE;
        }
      } else {
        signals.housingCostBurden = rawHousing;
      }
    }
    const violent = obs?.["31"]?.value;
    if (typeof violent === "number" && Number.isFinite(violent)) signals.violentCrimeRate = violent;
    const nonviolent = obs?.["32"]?.value;
    if (typeof nonviolent === "number" && Number.isFinite(nonviolent)) {
      signals.nonviolentCrimeRate = nonviolent;
    }
    if (
      signals.coverageRate !== undefined ||
      signals.housingCostBurden !== undefined ||
      signals.violentCrimeRate !== undefined ||
      signals.nonviolentCrimeRate !== undefined
    ) {
      resetMetricConsumerSignalsByState.set(board.regionId, signals);
    }
    const prior = politicalById.get(board.regionId);
    if (!prior || prior.countryId !== board.countryId) continue;
    const natEnergy = nationalEnergySecurityByCountry.get(board.countryId);
    const mergedObservations =
      !board.observations?.["58"] && natEnergy
        ? { ...board.observations, "58": natEnergy }
        : board.observations;
    politicalBaseModifiersByState.set(
      board.regionId,
      ownedPoliticalModifiers(
        prior.values,
        mergedObservations,
        board.countryId,
        eraYear ?? gameState?.currentYear ?? 1991
      )
    );
    politicalBoardByState.set(
      board.regionId,
      ownedPoliticalValues(
        prior.values,
        mergedObservations,
        board.countryId,
        eraYear ?? gameState?.currentYear ?? 1991
      )
    );
  }
  const researchClimate = researchClimateByCountry(
    [...politicalById].map(([id, row]) => ({
      countryId: row.countryId,
      standing: politicalBoardByState.get(id)?.["education.research"],
    })),
    wonRaces.map((race) => race.winner?.key)
  );
  const resetConditions = await resetConditionsRead;
  const regionalConditionMarginByState = new Map<string, number>();
  for (const metrics of allStateMetrics) {
    const stateId = String(metrics._id);
    if (NATIONAL_SCOPE_IDS.has(stateId)) continue;
    const modifiers =
      resetConditions
        .get(metrics.countryId as (typeof RESET_V2_COUNTRIES)[number])
        ?.modifiersByRegion.get(stateId) ??
      evaluateModifiers(buildFlatMetrics(metrics), {
        preset: gameState?.preset,
        countryId: metrics.countryId,
        year: eraYear,
      });
    regionalConditionMarginByState.set(stateId, computeRegionalConditionMargin(modifiers));
  }
  return {
    gameState,
    eraYear,
    portfolioAnchorValueByCorpId,
    bondAndImfPortfolioAnchorByCorpId,
    crossCorpStockHoldingsByHolderCorpId,
    researchClimate,
    politicalBaseModifiersByState,
    politicalBoardByState,
    resetMetricConsumerSignalsByState,
    ftaCoverage,
    extractionCapacityUtilBySector,
    activeDisasterEffectsByState,
    climateProfile,
    climateEnergyDemandByState,
    energyTransition,
    regionalConditionMarginByState,
  };
}
