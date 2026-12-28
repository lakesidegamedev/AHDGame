import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { loadHouseholdChannel } from "@/lib/stores/loadStoreSales";
import { commodityDetailPerTurn } from "./perTurnUnits";
import { settledCompanyVolumes } from "./settledCompanyVolumes";
import { worldFundedMarket } from "@/lib/market/producerMarket/fundedCountryViewRules";
import {
  companyBooksId,
  producerMarketCompanyBooksCollection,
  type ProducerMarketCompanyBooksDoc,
} from "@/lib/db/repositories/producerMarketCompanyBooks";
import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";
import { loadReachableBooks, reachableBooksFor } from "@/lib/trade/queries/loadReachableBooks";
import { getDb } from "@/lib/mongodb";
import {
  loadWorldBookTotals,
  withFundedNationalBalances,
} from "@/lib/market/producerMarket/loadFundedCountryBooks";
import { flowsFromWorldMarket, worldSupplyFigures } from "./worldSupplyRules";
import { fundedReachableBookEntries } from "@/lib/market/producerMarket/fundedCountryViewRules";
import { getMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import type { CommodityFlow as CommodityFlowDoc } from "@/lib/db/types/commodityFlow";
import type { SourcingNetworkDoc } from "@/lib/logistics/sourcingLedger";
import { getAuthUser } from "@/lib/auth";
import { getAllCountryAccess, getEconomyVisibleCountryIds } from "@/lib/countryAccess";
import type { CountryId } from "@/lib/constants/countries";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { CommodityPriceHistory } from "@/lib/db/types/commodityPriceHistory";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { State } from "@/lib/db/types/state";
import {
  COMMODITY_LABELS,
  COMMODITY_ICONS,
  COMMODITY_COLORS,
  COMMODITY_BASE_PRICES,
  COMMODITY_UNITS,
  COMMODITIES_NATIONAL_REGIONAL_PRICE_BLEND,
  EXTRACTABLE_RESOURCES,
  SECTOR_SUPPLY,
  SECTOR_DEMAND,
  dollarsToUnits,
  getCommodityStabilizer,
  computeMarketPrice,
  blendPrice,
} from "@/lib/constants/commodities";
import type { ExtractableResource } from "@/lib/constants/commodities";
import type { CommodityType } from "@/lib/constants/commodities";
import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporations";
import type { CorporationType, OperatingSectorType } from "@/lib/constants/corporations";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { getStateResourceCapacityCollection } from "@/lib/db/collections/stateResourceCapacity";
import { computeRollingAnnualizedPercentChange } from "@/lib/utils/rollingAnnualizedChange";
import {
  resolveCorpLiquidCurrencyCode,
  fxRateForSectorHostFromMap,
  loadFxRatesByCurrency,
  resolveSectorHostCurrencyCode,
  withAuthoredEraRates,
} from "@/lib/currency/corporationCapital";
import {
  budgetFxRateForCountry,
  govtHealthcareLatentUnits,
} from "@/lib/commodities/govtHealthcareLatentDemand";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { eraRateForCurrency } from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { computeSectorCommodityUnits } from "@/lib/corporations/corpCommodityFlows";
import { consumerEconomyShare } from "@/lib/market/producerMarket/consumerEconomyRules";
import { estimateStateFullCapacityOneHopFreightTeu } from "@/lib/logistics/freightVisibility";
import { SHIPPED_COMMODITIES } from "@/lib/logistics/freightClass";
import {
  aggregateRealizedCommodityVolumes,
  isExtractionExceptionCommodity,
  REALIZED_COMMODITY_ROUNDING_DECIMALS,
  REALIZED_COMMODITY_ROUNDING_UNIT,
} from "@/lib/commodities/realizedCommodityBasis";
import type { RealizedLeaderboardSector } from "@/lib/commodities/realizedCommodityBasis";
import {
  inputDemandRealPhaseProgress,
  inputDemandRealPhaseStartTurnFrom,
  sectorPriceLeg,
} from "@/lib/market/inputDemandRealPhase";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { buildScarcityBreakdown } from "@/lib/market/priceBreakdownRules";
import { loadPriceCapBasis } from "@/lib/market/priceCapBasisLoad";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import { commodityFlowsCollection } from "@/lib/db/repositories/commodityFlows";
import { commodityPriceHistoryCollection } from "@/lib/db/repositories/commodityPriceHistory";
import { sourcingNetworkLoadCollection } from "@/lib/db/repositories/sourcingNetworkLoad";
import { loadFundedBuyerSources } from "@/lib/commodities/fundedBuyerSources";
import {
  depositMarketHeatMultiplier,
  extractionRebalanceShare,
  slidingDepositCapacity,
} from "@/lib/extraction/rules/extractionRebalance";
import {
  getSeededStateResources,
  loadSharedSlidingDepositRuntimeInputs,
} from "@/lib/extraction/slidingDepositContext";

const COMMODITY_DETAIL_SECTOR_PROJECTION = {
  _id: 0,
  corporationId: 1,
  countryId: 1,
  stateId: 1,
  sectorType: 1,
  revenue: 1,
  strategyId: 1,
  transitionFromStrategyId: 1,
  transitionStartTurn: 1,
  clearingFactor: 1,
  soldFraction: 1,
  producedUnits: 1,
  operatingCapacityUnits: 1,
  capitalStock: 1,
  mothballed: 1,
  productionPolicyLevel: 1,
  embargoSuspended: 1,
  embargoExportExposure: 1,
  militaryDivertedFraction: 1,
  militaryDivertedTurn: 1,
} satisfies Partial<Record<keyof CorporateSector, 0 | 1>>;

type CommodityDetailSector = Pick<
  CorporateSector,
  Exclude<keyof typeof COMMODITY_DETAIL_SECTOR_PROJECTION, "_id">
>;

/** Sector-type flow rows for the Production Flow panel: base tables plus strategies that add commodities not present in the base map. */
function buildSectorFlowRows(
  commodity: CommodityType,
  kind: "supply" | "demand"
): { sectorType: OperatingSectorType; label: string; rate: number }[] {
  const rows: { sectorType: OperatingSectorType; label: string; rate: number }[] = [];
  const baseFlows = kind === "supply" ? SECTOR_SUPPLY : SECTOR_DEMAND;

  for (const [sectorType, flows] of Object.entries(baseFlows)) {
    if (!flows) continue;
    for (const flow of flows) {
      if (flow.commodity === commodity) {
        rows.push({
          sectorType: sectorType as OperatingSectorType,
          label: OPERATING_SECTOR_TYPE_LABELS[sectorType as OperatingSectorType],
          rate: flow.rate,
        });
      }
    }
  }

  for (const [sectorType, strategies] of Object.entries(SECTOR_STRATEGIES)) {
    const st = sectorType as OperatingSectorType;
    const baseCommodities = new Set((baseFlows[st] ?? []).map((f) => f.commodity));
    for (const strat of strategies) {
      if (strat.id === "standard") continue;
      const commodityMap = kind === "supply" ? strat.supply : strat.demand;
      const rate = commodityMap[commodity];
      if (rate == null || rate <= 0) continue;
      if (baseCommodities.has(commodity)) continue;
      rows.push({
        sectorType: st,
        label: `${OPERATING_SECTOR_TYPE_LABELS[st]} — ${strat.name}`,
        rate,
      });
    }
  }

  return rows;
}

function buildCorpVolumeRows(
  unitsByCorp: Iterable<[string, number]>,
  corpMap: Map<
    string,
    Pick<
      Corporation,
      | "_id"
      | "name"
      | "type"
      | "sequentialId"
      | "logoUrl"
      | "countryId"
      | "countryOwnerId"
      | "liquidCurrencyCode"
    >
  >
) {
  return [...unitsByCorp]
    .sort((a, b) => b[1] - a[1])
    .map(([corpId, units]) => {
      const corp = corpMap.get(corpId);
      return {
        corpId,
        name: corp?.name ?? "Unknown",
        type: corp?.type,
        typeLabel: corp?.type ? OPERATING_SECTOR_TYPE_LABELS[corp.type] : undefined,
        sequentialId: corp?.sequentialId,
        logoUrl: corp?.logoUrl,
        units: Math.round(units * 100) / 100,
      };
    });
}

/**
 * Build the commodity detail payload for a single commodity.
 * Returns detailed data for a single commodity including price history,
 * global supply/demand, which sectors supply/demand it, and top
 * corporations by production/consumption volume.
 */
export async function getCommodityDetailData(
  commodity: CommodityType,
  options: { includeHeavy?: boolean } = {}
) {
  try {
    const includeHeavy = options.includeHeavy ?? true;
    const db = await getDb();
    // Only the heavy payload renders the map, so the light header request does
    // not pay for this read.
    const reachableBooks = includeHeavy ? await loadReachableBooks(db) : null;
    const gameState = await gameStateCollection<{
      _id: string;
      currentTurn?: number;
      worldEpochId?: string;
    }>(db).findOne({ _id: "current" }, { projection: { _id: 1, currentTurn: 1, worldEpochId: 1 } });
    const currentTurn = gameState?.currentTurn ?? 1;
    const targetTurn = Math.max(1, currentTurn - TURNS_PER_YEAR);

    // Parallel fetches
    const [
      currentPrice,
      history,
      rollingReference,
      oldestHistory,
      freightStateSupplyDocs,
      latestSourcingNetwork,
      priceConfigDoc,
    ] = await Promise.all([
      commodityPricesCollection(db).findOne({ commodity }),
      commodityPriceHistoryCollection(db)
        .find({ commodity, turn: { $lte: currentTurn } })
        .sort({ turn: -1 })
        .limit(200)
        .toArray(),
      commodityPriceHistoryCollection(db).findOne(
        { commodity, turn: { $lte: targetTurn } },
        { sort: { turn: -1 } }
      ),
      commodityPriceHistoryCollection(db).findOne(
        { commodity, turn: { $lte: currentTurn } },
        { sort: { turn: 1 } }
      ),
      includeHeavy && commodity === "freight"
        ? commodityPricesCollection(db)
            .find({ commodity: { $in: [...SHIPPED_COMMODITIES] } })
            .project<{ commodity: CommodityType; stateSupply?: Record<string, number> }>({
              commodity: 1,
              stateSupply: 1,
            })
            .toArray()
        : Promise.resolve(
            [] as { commodity: CommodityType; stateSupply?: Record<string, number> }[]
          ),
      includeHeavy && commodity === "freight"
        ? sourcingNetworkLoadCollection<SourcingNetworkDoc>(db)
            .find({})
            .sort({ turn: -1 })
            .limit(1)
            .toArray()
        : Promise.resolve([] as SourcingNetworkDoc[]),
      gameConfigCollection<{
        _id: string;
        producerPriceMaxMove?: number;
        producerScarcityMaxMove?: number;
        producerMarketLiveFromTurn?: number;
      }>(db).findOne(
        { _id: "default" },
        {
          projection: {
            producerPriceMaxMove: 1,
            producerScarcityMaxMove: 1,
            producerMarketLiveFromTurn: 1,
          },
        }
      ),
    ]);
    // Country views read the funded country book of the price row's turn when
    // there is one: stored nationalDemand misses buyers with no state (public,
    // military and investment orders). See fundedCountryViewRules.
    const nationalView = currentPrice
      ? (await withFundedNationalBalances(db, [currentPrice], gameState?.worldEpochId))[0]
      : null;
    // The world market as the sum of the country books, so its rows (who
    // offered and who bought, imports and exports) add up to the totals shown.
    const worldMarket = nationalView?.fundedCountryBooks
      ? worldFundedMarket(nationalView.fundedCountryBooks)
      : undefined;
    const isFundedWorld =
      Boolean(nationalView?.fundedCountryBooks) ||
      (typeof priceConfigDoc?.producerMarketLiveFromTurn === "number" &&
        currentTurn >= priceConfigDoc.producerMarketLiveFromTurn);
    const freightMode = isFundedWorld ? ("funded" as const) : ("sourcing" as const);
    // Each company's settled part of those books, when the turn recorded it.
    const companyBooks =
      includeHeavy && worldMarket && gameState?.worldEpochId && currentPrice
        ? await producerMarketCompanyBooksCollection<ProducerMarketCompanyBooksDoc>(db).findOne({
            _id: companyBooksId(gameState.worldEpochId, currentPrice.turn, commodity),
          })
        : null;

    // World supply and demand on the chart: the traded market (the country
    // books, background economy included) on every turn that has one.
    const historyWorld = worldMarket
      ? await loadWorldBookTotals(db, {
          commodities: [commodity],
          fromTurn: Math.min(...history.map((h) => h.turn)),
          toTurn: Math.max(...history.map((h) => h.turn)),
          worldEpochId: gameState?.worldEpochId,
        })
      : null;

    let allSectors: CommodityDetailSector[] = [];
    let allCorps: Pick<
      Corporation,
      | "_id"
      | "name"
      | "type"
      | "sequentialId"
      | "logoUrl"
      | "countryId"
      | "countryOwnerId"
      | "liquidCurrencyCode"
      | "marketingBudget"
      | "headquartersState"
    >[] = [];
    let allStates: State[] = [];
    if (includeHeavy) {
      [allSectors, allCorps, allStates] = await Promise.all([
        corporateSectorsCollection(db)
          .find({}, { projection: COMMODITY_DETAIL_SECTOR_PROJECTION })
          .toArray(),
        corporationsCollection(db)
          .find({})
          .project<
            Pick<
              Corporation,
              | "_id"
              | "name"
              | "type"
              | "sequentialId"
              | "logoUrl"
              | "countryId"
              | "countryOwnerId"
              | "liquidCurrencyCode"
              | "marketingBudget"
              | "headquartersState"
            >
          >({
            _id: 1,
            name: 1,
            type: 1,
            sequentialId: 1,
            logoUrl: 1,
            countryId: 1,
            countryOwnerId: 1,
            liquidCurrencyCode: 1,
            ...(commodity === "advertising" ? { marketingBudget: 1, headquartersState: 1 } : {}),
          })
          .toArray(),
        statesCollection(db)
          .find({}, { projection: { _id: 1, countryId: 1 } })
          .toArray(),
      ]);
    }

    // Build state → country lookup for client-side aggregation
    const stateCountryMap: Record<string, string> = {};
    for (const s of allStates) {
      stateCountryMap[s._id] = s.countryId;
    }

    // Determine which state IDs are accessible based on enabled countries
    const authUser = includeHeavy ? await getAuthUser() : null;
    const isAdmin = authUser?.isAdmin === true;
    let allowedStateIds: Set<string> | null = null;
    if (includeHeavy && !isAdmin) {
      const enabledCountries = await getEconomyVisibleCountryIds();
      allowedStateIds = new Set(
        Object.entries(stateCountryMap)
          .filter(([, countryId]) => enabledCountries.includes(countryId as CountryId))
          .map(([stateId]) => stateId)
      );
    }

    // Commodity figures are public for registered countries, without widening
    // access to company details or any other route. Only add regions with both
    // recorded figures; missing data is not a zero-valued market.
    let commodityStateIds = allowedStateIds;
    if (includeHeavy && allowedStateIds) {
      const registered = await getAllCountryAccess(db);
      commodityStateIds = new Set(allowedStateIds);
      for (const [stateId, countryId] of Object.entries(stateCountryMap)) {
        if (
          registered[countryId as CountryId]?.registered &&
          currentPrice?.stateSupply?.[stateId] != null &&
          currentPrice?.stateDemand?.[stateId] != null
        )
          commodityStateIds.add(stateId);
      }
    }
    const filterCommodityStateMap = (map: Record<string, number>): Record<string, number> =>
      commodityStateIds
        ? Object.fromEntries(Object.entries(map).filter(([id]) => commodityStateIds!.has(id)))
        : map;

    const synthesizeCompositeStatePrices = (
      stateIds: string[],
      prices: Record<string, number>,
      supply: Record<string, number>,
      demand: Record<string, number>,
      globalPrice: number,
      basePrice: number,
      nationalPrices: Record<string, number>,
      stateCountry: Record<string, string>,
      isMacroPriceBlend: boolean
    ): Record<string, number> => {
      const result: Record<string, number> = {};
      for (const stateId of stateIds) {
        if (prices[stateId] != null) {
          result[stateId] = prices[stateId];
          continue;
        }
        // Three-leg fallback mirrors commodityPriceTurn: 50/25/25 with the
        // regional leg redirected to national for macro-driven commodities.
        const countryId = stateCountry[stateId];
        const nationalLeg =
          countryId && nationalPrices[countryId] != null ? nationalPrices[countryId] : globalPrice;
        const regionalLeg = isMacroPriceBlend
          ? nationalLeg
          : computeMarketPrice(basePrice, supply[stateId] ?? 0, demand[stateId] ?? 0);
        result[stateId] = blendPrice(globalPrice, nationalLeg, regionalLeg);
      }
      return result;
    };

    // Reverse history to chronological order
    history.reverse();

    // Build corp lookup
    const corpMap = new Map(allCorps.map((c) => [c._id.toString(), c]));

    // Per-corp FX normalizes sector revenue to ₳ for retail demand and
    // realized producer/consumer volumes. Unused on the light header path.
    const fxByCurrency = includeHeavy ? await loadFxRatesByCurrency(db) : new Map();
    const worldPreset = includeHeavy ? await loadWorldPreset(db) : "modern";
    if (includeHeavy) withAuthoredEraRates(fxByCurrency, worldPreset);
    const fxByCorpId = new Map<string, { code: CurrencyCode | undefined; rate: number }>();
    for (const c of allCorps) {
      fxByCorpId.set(c._id.toString(), {
        code: resolveSectorHostCurrencyCode(
          { countryId: (c.countryId ?? c.countryOwnerId) as string | null },
          c
        ),
        rate: fxRateForSectorHostFromMap(
          { countryId: (c.countryId ?? c.countryOwnerId) as string | null },
          c,
          fxByCurrency
        ),
      });
    }
    // NOTE: fxByCorpId intentionally uses sector-host resolution (home country
    // fallback), matching the corporation commodities route, so the retail
    // synthetic leg and the realized leaderboard below normalize on the same
    // anchor basis the world supply ledger uses.

    // World context for the realized physical-unit basis (same turn, same
    // scope as the corporation tab). Loaded once; the leaderboard aggregation
    // below runs every sector through `computeSectorCommodityUnits`, the exact
    // chain `computeCorpCommodityFlows` uses.
    const eraUnitScale = getEraUnitScale(worldPreset);
    const [gameConfigDoc, gameStateDoc, stateResourceDocs] = includeHeavy
      ? await Promise.all([
          gameConfigCollection<{
            _id: string;
            commandEconomyEnabled?: boolean;
            inputDemandRealPhaseStartTurn?: number;
            producerExtractionRebalanceStage?: number;
            producerExtractionRebalanceStartTurn?: number;
            producerConsumerEconomyStage?: number;
            producerConsumerEconomyStartTurn?: number;
          }>(db).findOne(
            { _id: "default" },
            {
              projection: {
                commandEconomyEnabled: 1,
                inputDemandRealPhaseStartTurn: 1,
                producerExtractionRebalanceStage: 1,
                producerExtractionRebalanceStartTurn: 1,
                producerConsumerEconomyStage: 1,
                producerConsumerEconomyStartTurn: 1,
              },
            }
          ),
          gameStateCollection<{
            _id: string;
            currentYear?: number;
            preset?: string;
            hardwareInputReliefStartTurn?: number;
          }>(db).findOne(
            { _id: "current" },
            { projection: { currentYear: 1, preset: 1, hardwareInputReliefStartTurn: 1 } }
          ),
          (await getStateResourceCapacityCollection(db))
            .find({}, { projection: { stateId: 1, resources: 1 } })
            .toArray(),
        ])
      : [null, null, [] as { stateId: string; resources?: Record<string, number> | null }[]];
    const marketingBudgets =
      includeHeavy && commodity === "advertising"
        ? allCorps
            .flatMap((corp) => {
              if (!Number.isFinite(corp.marketingBudget) || corp.marketingBudget <= 0) return [];
              if (allowedStateIds && !allowedStateIds.has(corp.headquartersState)) return [];
              const code = resolveCorpLiquidCurrencyCode(corp);
              const rate =
                (code
                  ? (fxByCurrency.get(code) ?? eraRateForCurrency(code, worldPreset))
                  : undefined) ?? 1;
              const dailyBudgetAnchor = readCorpEconomicAnchor(corp.marketingBudget, code, rate);
              if (!Number.isFinite(dailyBudgetAnchor) || dailyBudgetAnchor <= 0) return [];
              return [
                {
                  corpId: corp._id.toString(),
                  name: corp.name,
                  type: corp.type,
                  typeLabel: OPERATING_SECTOR_TYPE_LABELS[corp.type],
                  sequentialId: corp.sequentialId,
                  logoUrl: corp.logoUrl,
                  headquartersState: corp.headquartersState,
                  countryId: stateCountryMap[corp.headquartersState],
                  dailyBudgetAnchor,
                },
              ];
            })
            .sort((a, b) => b.dailyBudgetAnchor - a.dailyBudgetAnchor)
        : undefined;

    const stateResourcesByState = new Map(
      (stateResourceDocs ?? []).map((doc) => [doc.stateId, doc.resources ?? null])
    );
    let freightNetwork:
      | {
          turn: number | null;
          states: Record<
            string,
            { observedLoad: number; capacity: number; fullCapacityOneHopEstimate: number | null }
          >;
        }
      | undefined;

    // Sector-type supply/demand (base tables + operating strategies that add inputs/outputs not in base)
    const suppliers = buildSectorFlowRows(commodity, "supply");
    const consumers = buildSectorFlowRows(commodity, "demand");

    // ── Compute top producers and demanders by corporation ──────────────────
    // Prefer the world's OWN seeded basePrice (era-scaled) over the modern constant.
    const basePrice = currentPrice?.basePrice ?? COMMODITY_BASE_PRICES[commodity];

    const totalDemand = currentPrice?.globalDemand ?? 0;
    let totalCorporateDemand = 0;
    let nonCorporateDemandShare = 0;
    const topProducers = [] as {
      corpId: string;
      name: string;
      type?: CorporationType;
      typeLabel?: string;
      sequentialId?: number;
      logoUrl?: string;
      units: number;
    }[];
    const topConsumers = [] as {
      corpId: string;
      name: string;
      type?: CorporationType;
      typeLabel?: string;
      sequentialId?: number;
      logoUrl?: string;
      units: number;
    }[];
    const topProducersByCountry: Partial<
      Record<
        CountryId,
        {
          corpId: string;
          name: string;
          type?: CorporationType;
          typeLabel?: string;
          sequentialId?: number;
          logoUrl?: string;
          units: number;
        }[]
      >
    > = {};
    const topConsumersByCountry: Partial<
      Record<
        CountryId,
        {
          corpId: string;
          name: string;
          type?: CorporationType;
          typeLabel?: string;
          sequentialId?: number;
          logoUrl?: string;
          units: number;
        }[]
      >
    > = {};

    if (includeHeavy) {
      // Realized physical-unit basis, shared with the corporation tab: every
      // sector runs through `computeSectorCommodityUnits` (measured production
      // + utilization-scaled inputs), the exact chain behind
      // `computeCorpCommodityFlows`. Revenue / price never masquerades as
      // realized output. Extraction keeps the documented exception (nameplate
      // plus state-capacity filter; unpersisted turn factors are not
      // reconstructed).
      const natcorpIds = new Set(
        allCorps.filter((c) => !!c.countryOwnerId).map((c) => c._id.toString())
      );
      const mode = await getMarketSystemMode();
      const realizedSectors: RealizedLeaderboardSector[] = allSectors.map((sector) => {
        const corpId = sector.corporationId.toString();
        const corp = corpMap.get(corpId);
        const hostCurrencyCode = resolveSectorHostCurrencyCode(
          {
            countryId:
              (sector.countryId as string | null | undefined) ??
              stateCountryMap[sector.stateId] ??
              corp?.countryId ??
              corp?.countryOwnerId ??
              null,
          },
          corp ?? null
        );
        return {
          sectorType: sector.sectorType,
          stateId: sector.stateId,
          countryId:
            (sector.countryId as string | null | undefined) ??
            stateCountryMap[sector.stateId] ??
            null,
          revenue: sector.revenue,
          strategyId: sector.strategyId,
          transitionFromStrategyId: sector.transitionFromStrategyId,
          transitionStartTurn: sector.transitionStartTurn,
          revenueAnchor: readCorpEconomicAnchor(
            sector.revenue,
            hostCurrencyCode,
            fxRateForSectorHostFromMap(
              {
                countryId:
                  (sector.countryId as string | null | undefined) ??
                  stateCountryMap[sector.stateId] ??
                  corp?.countryId ??
                  corp?.countryOwnerId ??
                  null,
              },
              corp ?? null,
              fxByCurrency
            )
          ),
          priceLeg: sectorPriceLeg(sector.clearingFactor, sector.soldFraction),
          producedUnits: sector.producedUnits,
          capacityUnits: sector.operatingCapacityUnits ?? sector.capitalStock ?? null,
          mothballed: sector.mothballed,
          productionPolicyLevel: sector.productionPolicyLevel,
          embargoSuspended: sector.embargoSuspended,
          embargoExportExposure: sector.embargoExportExposure,
          militaryDivertedFraction: sector.militaryDivertedFraction,
          militaryDivertedTurn: sector.militaryDivertedTurn,
          corporationId: corpId,
          isNatcorp: natcorpIds.has(corpId),
        };
      });
      const realizedContext = {
        plantsEnabled: marketAtLeast(mode, "plants"),
        eraUnitScale,
        currentYear: gameStateDoc?.currentYear ?? null,
        preset: gameStateDoc?.preset,
        hardwareInputReliefStartTurn: gameStateDoc?.hardwareInputReliefStartTurn,
        inputDemandRealPhase: inputDemandRealPhaseProgress(
          inputDemandRealPhaseStartTurnFrom(gameConfigDoc),
          currentTurn
        ),
        commandEconomyEnabled: gameConfigDoc?.commandEconomyEnabled === true,
        consumerShare: consumerEconomyShare(
          gameConfigDoc?.producerConsumerEconomyStage,
          gameConfigDoc?.producerConsumerEconomyStartTurn,
          currentTurn
        ),
        stateResourcesByState,
      };
      const realized = aggregateRealizedCommodityVolumes(
        realizedSectors,
        commodity,
        currentTurn,
        realizedContext,
        (stateId) => stateCountryMap[stateId]
      );
      const corpSupply = realized.supplyByCorp;
      const corpDemand = realized.demandByCorp;
      const corpSupplyByCountry = realized.supplyByCountry as Map<CountryId, Map<string, number>>;
      const corpDemandByCountry = realized.demandByCountry as Map<CountryId, Map<string, number>>;

      // Sort all producers and consumers (client handles pagination)
      topProducers.push(...buildCorpVolumeRows(corpSupply.entries(), corpMap));
      topConsumers.push(...buildCorpVolumeRows(corpDemand.entries(), corpMap));
      for (const [countryId, unitsByCorp] of corpSupplyByCountry.entries()) {
        topProducersByCountry[countryId] = buildCorpVolumeRows(unitsByCorp.entries(), corpMap);
      }
      for (const [countryId, unitsByCorp] of corpDemandByCountry.entries()) {
        topConsumersByCountry[countryId] = buildCorpVolumeRows(unitsByCorp.entries(), corpMap);
      }
      // Settled company books replace the estimates: what each company offered
      // and ordered on the market, the units the totals above are made of.
      if (companyBooks) {
        const settled = settledCompanyVolumes(companyBooks.rows);
        topProducers.splice(
          0,
          topProducers.length,
          ...buildCorpVolumeRows(settled.offered, corpMap)
        );
        topConsumers.splice(
          0,
          topConsumers.length,
          ...buildCorpVolumeRows(settled.requested, corpMap)
        );
        for (const key of Object.keys(topProducersByCountry))
          delete topProducersByCountry[key as CountryId];
        for (const key of Object.keys(topConsumersByCountry))
          delete topConsumersByCountry[key as CountryId];
        for (const [countryId, units] of settled.offeredByCountry)
          topProducersByCountry[countryId as CountryId] = buildCorpVolumeRows(units, corpMap);
        for (const [countryId, units] of settled.requestedByCountry)
          topConsumersByCountry[countryId as CountryId] = buildCorpVolumeRows(units, corpMap);
      }

      // Company demand is per turn; the market totals it is netted against are
      // on the price phase's basis, so scale it before subtracting.
      totalCorporateDemand =
        [...corpDemand.values()].reduce((sum, units) => sum + units, 0) * TURNS_PER_DAY;
      const nonCorporateDemand = Math.max(0, totalDemand - totalCorporateDemand);
      nonCorporateDemandShare =
        totalDemand > 0 ? Math.round((nonCorporateDemand / totalDemand) * 1000) / 10 : 0;

      // Legacy sourcing-network load is only active outside the funded producer
      // market; on funded worlds freight clears on the country book shown above.
      if (commodity === "freight" && freightMode === "sourcing") {
        const corporateOutputByState: Record<string, Record<string, number>> = {};
        const estimateSectors = realizedSectors.flatMap((sector) => {
          if (allowedStateIds && !allowedStateIds.has(sector.stateId)) return [];
          const { supply } = computeSectorCommodityUnits(
            sector,
            currentTurn,
            sector.isNatcorp === undefined
              ? realizedContext
              : { ...realizedContext, isNatcorp: sector.isNatcorp }
          );
          const outputByCommodity = Object.fromEntries(supply);
          const corporateStateOutput = (corporateOutputByState[sector.stateId] ??= {});
          for (const [outputCommodity, units] of supply) {
            corporateStateOutput[outputCommodity] =
              (corporateStateOutput[outputCommodity] ?? 0) + units;
          }
          return [
            {
              stateId: sector.stateId,
              producedUnits:
                sector.sectorType === "extraction" ? sector.capacityUnits : sector.producedUnits,
              capacityUnits: sector.capacityUnits,
              outputByCommodity,
              nameplateBasis: sector.sectorType === "extraction" || !marketAtLeast(mode, "plants"),
            },
          ];
        });
        const allStateOutputByCommodity: Record<string, Record<string, number>> = {};
        for (const priceDoc of freightStateSupplyDocs) {
          const stateMap = priceDoc.stateSupply ?? {};
          for (const [stateId, rawUnits] of Object.entries(stateMap)) {
            if (allowedStateIds && !allowedStateIds.has(stateId)) continue;
            const outputByCommodity = (allStateOutputByCommodity[stateId] ??= {});
            outputByCommodity[priceDoc.commodity] = Number(rawUnits) || 0;
          }
        }
        const fullCapacityOneHopEstimate = estimateStateFullCapacityOneHopFreightTeu({
          sectors: estimateSectors,
          corporateOutputByState,
          stateOutputByCommodity: allStateOutputByCommodity,
        });
        const latestNetwork = latestSourcingNetwork[0];
        const stateIds = Object.keys(stateCountryMap).filter(
          (stateId) => !allowedStateIds || allowedStateIds.has(stateId)
        );
        freightNetwork = {
          turn: latestNetwork?.turn ?? null,
          states: Object.fromEntries(
            stateIds.map((stateId) => {
              const observed = latestNetwork?.freightTeuByState[stateId];
              return [
                stateId,
                {
                  observedLoad:
                    Math.max(0, observed?.bulk ?? 0) + Math.max(0, observed?.special ?? 0),
                  capacity: Math.max(0, currentPrice?.stateSupply?.[stateId] ?? 0),
                  fullCapacityOneHopEstimate: Object.hasOwn(fullCapacityOneHopEstimate, stateId)
                    ? fullCapacityOneHopEstimate[stateId]
                    : 0,
                },
              ];
            })
          ),
        };
      }
    }

    const otherAdvertisingDemand = Math.max(0, totalDemand - totalCorporateDemand);

    // ── Demand driver metadata ──────────────────────────────────────────────
    let demandDriver: {
      type: string;
      label: string;
      description: string;
      sourceLabel?: string;
      sourceUnits?: number;
      sourceShare?: number;
      consumerNote?: string;
    } | null = null;
    if (commodity === "advertising") {
      demandDriver = {
        type: "corporate",
        label: "Corporate Demand",
        description:
          "Across the global market, marketing spending contributes to advertising demand after funding limits and market adjustments. Other demand is stored total demand minus realized plant input demand. It includes marketing and other market demand, not an exact marketing total or per-company attribution.",
        consumerNote:
          "Top Consumers shows realized plant input demand only. Marketing and other market demand are excluded. Configured company budgets are listed separately; historical marketing demand is not attributed per company.",
        ...(includeHeavy
          ? {
              sourceLabel: "Other global demand (including marketing)",
              sourceUnits: Math.round(otherAdvertisingDemand * 100) / 100,
              sourceShare: nonCorporateDemandShare,
            }
          : {}),
      };
    } else if (commodity === "financial_services") {
      demandDriver = {
        type: "macro",
        label: "Macro Demand",
        description:
          "Most financial contract demand is generated economy-wide from state GDP, interest rates, and GDP growth. Direct corporate input demand is only part of the market.",
        ...(includeHeavy
          ? {
              sourceLabel: "Economy-wide demand",
              sourceUnits: Math.round((totalDemand - totalCorporateDemand) * 100) / 100,
              sourceShare: nonCorporateDemandShare,
              consumerNote:
                "Top Consumers only shows direct corporate input demand. Most financial contract demand comes from economy-wide macro demand shown above.",
            }
          : {}),
      };
    }

    // A funded turn names its real non-company buyers; formula rows are not buyers there.
    const fundedBuyerSources = await loadFundedBuyerSources(
      db,
      commodity,
      currentPrice?.turn,
      gameState?.worldEpochId
    );

    // Households buy some goods through stores and the rest direct; the page shows the split.
    const householdChannel = await loadHouseholdChannel(
      db,
      gameState?.worldEpochId,
      currentPrice?.turn,
      commodity
    );

    // ── Synthetic demand sources for display ──────────────────────────────────
    const syntheticDemandSources: {
      name: string;
      type: "system";
      units: number;
      description: string;
    }[] =
      commodity === "advertising"
        ? []
        : [
            {
              name: "Base Economic Demand",
              type: "system",
              units: getCommodityStabilizer(commodity),
              description: "Baseline market activity representing background economic demand",
            },
          ];

    // The residual includes baseline and retail demand, so do not add those again.
    if (includeHeavy && commodity === "advertising" && otherAdvertisingDemand > 0) {
      syntheticDemandSources.push({
        name: "Other demand (including marketing)",
        type: "system",
        units: Math.round(otherAdvertisingDemand * 100) / 100,
        description:
          "Stored global demand minus realized plant input demand. Includes marketing and other market demand; not an exact marketing total or per-company attribution.",
      });
    }

    const retailDemandFlows =
      includeHeavy && commodity !== "advertising" ? SECTOR_DEMAND["retail"] : undefined;
    if (retailDemandFlows) {
      const retailFlow = retailDemandFlows.find((f) => f.commodity === commodity);
      if (retailFlow) {
        let retailDemandUnits = 0;
        for (const sector of allSectors) {
          if (sector.sectorType === "retail") {
            // Cross-corp retail aggregation — normalize each sector's revenue
            // to ₳ via the owning corp's FX before multiplying by the
            // ₳-calibrated retailFlow.rate.
            const fx = fxByCorpId.get(sector.corporationId.toString());
            const sectorRevenueAnchor = readCorpEconomicAnchor(
              sector.revenue,
              fx?.code,
              fx?.rate ?? 1
            );
            retailDemandUnits += dollarsToUnits(sectorRevenueAnchor * retailFlow.rate, basePrice);
          }
        }
        if (retailDemandUnits > 0) {
          syntheticDemandSources.push({
            name: "GDP-Scaled Retail Demand",
            type: "system",
            units: Math.round(retailDemandUnits * 100) / 100,
            description: "Consumer demand flowing through retail channels, scaled by GDP growth",
          });
        }
      }
    }

    // GDP-scaled construction demand for building materials
    if (includeHeavy && commodity === "building_materials") {
      const macroDemand = Math.max(
        0,
        totalDemand - totalCorporateDemand - getCommodityStabilizer(commodity)
      );
      if (macroDemand > 0) {
        syntheticDemandSources.push({
          name: "GDP-Scaled Construction Demand",
          type: "system",
          units: Math.round(macroDemand * 100) / 100,
          description:
            "Construction and infrastructure demand driven by state GDP levels and economic growth",
        });
      }
    }

    // Economy-wide financial demand from bond/debt markets (latent demand not captured by corps)
    if (commodity === "financial_services") {
      const latentDemand = Math.max(
        0,
        totalDemand - totalCorporateDemand - getCommodityStabilizer(commodity)
      );
      if (latentDemand > 0) {
        syntheticDemandSources.push({
          name: "Economy-wide Financial Demand",
          type: "system",
          units: Math.round(latentDemand * 100) / 100,
          description:
            "Demand from sovereign and corporate debt markets, interest rate environment, and economy-wide financial activity not captured in direct corporate input demand",
        });
      }
    }

    // Per-state extraction capacity for extractable commodities
    let capacityByState: Record<string, number> | undefined;
    let totalCapacity: number | undefined;
    if (includeHeavy && (EXTRACTABLE_RESOURCES as readonly string[]).includes(commodity)) {
      const resource = commodity as ExtractableResource;
      const rebalanceShare = extractionRebalanceShare(
        gameConfigDoc?.producerExtractionRebalanceStage,
        gameConfigDoc?.producerExtractionRebalanceStartTurn,
        currentTurn
      );
      const slidingRuntime =
        rebalanceShare > 0
          ? await loadSharedSlidingDepositRuntimeInputs(db, worldPreset, currentTurn).catch(
              () => null
            )
          : null;
      const resourceHeat =
        slidingRuntime?.marketHeatByResource[resource] ??
        depositMarketHeatMultiplier(currentPrice?.globalDemand, currentPrice?.globalSupply);
      const capDocs = await stateResourceCapacityCollection(db)
        .find({}, { projection: { stateId: 1, countryId: 1, resources: 1 } })
        .toArray();
      capacityByState = {};
      totalCapacity = 0;
      for (const doc of capDocs) {
        if (allowedStateIds && !allowedStateIds.has(doc.stateId)) continue;
        const rawCap = doc.resources?.[resource] ?? 0;
        const countryId = doc.countryId ?? stateCountryMap[doc.stateId];
        const seededCap =
          rebalanceShare > 0
            ? getSeededStateResources(countryId, doc.stateId, worldPreset)?.[resource]
            : undefined;
        const cap =
          rawCap > 0
            ? slidingDepositCapacity({
                storedCapacity: rawCap,
                seededCapacity: seededCap,
                resource,
                rebalanceShare,
                econScale: countryId ? (slidingRuntime?.econScaleByCountry.get(countryId) ?? 0) : 0,
                marketHeatMultiplier: resourceHeat,
              })
            : 0;
        if (cap > 0) {
          capacityByState[doc.stateId] = cap;
          totalCapacity += cap;
        }
      }
    }

    // Government healthcare expenditure (national budgets: Medicare, NHS, etc.)
    if (commodity === "healthcare_services" && fundedBuyerSources == null) {
      const federalBudgets = await federalBudgetCollection(db)
        // Whole category map, and alias-resolved below, so this panel reports
        // the same number the turn books. UK/CN/IE spell the category `health`
        // and were silently contributing nothing here too.
        .find({}, { projection: { countryId: 1, "spending.byCategory": 1 } })
        .toArray();

      const govtFx = includeHeavy ? fxByCurrency : await loadFxRatesByCurrency(db);
      const govtPreset = includeHeavy ? worldPreset : await loadWorldPreset(db);
      withAuthoredEraRates(govtFx, govtPreset);
      const govtHealthcareUnits = govtHealthcareLatentUnits(
        federalBudgets,
        basePrice,
        (countryId) => budgetFxRateForCountry(countryId, govtFx, govtPreset),
        TURNS_PER_YEAR
      );
      if (govtHealthcareUnits > 0) {
        syntheticDemandSources.push({
          name: "Government Healthcare Budget (latent)",
          type: "system",
          units: Math.round(govtHealthcareUnits * 100) / 100,
          description:
            "Latent demand implied by national healthcare budgets (Medicare/Medicaid, NHS, etc.), converted to anchor currency. This is the uncapped figure. The market books only the part that fits within a multiple of last turn's supply, so booked demand can be much lower.",
        });
      }
    }

    // Flow ledger (marketSystemMode >= "ledger"): latest row for this commodity.
    let flows:
      | {
          basis: CommodityFlowDoc["basis"];
          clearingBasis: CommodityFlowDoc["clearingBasis"];
          turn: number;
          clearedUnits: number;
          clearedUnitsPooled: number;
          unmetDemandUnits: number;
          unmetDemandUnitsPooled: number;
          surplusUnits: number;
          surplusUnitsPooled: number;
          stockUnits: number | null;
          coverTurns: number | null;
        }
      | undefined;
    if (marketAtLeast(await getMarketSystemMode(), "ledger")) {
      const flowDoc = await commodityFlowsCollection<CommodityFlowDoc>(db)
        .find({ commodity })
        .sort({ turn: -1 })
        .limit(1)
        .next();
      if (flowDoc) {
        flows = {
          basis: flowDoc.basis ?? "ledger_aggregate",
          clearingBasis: flowDoc.clearingBasis ?? "global_pooled_availability",
          turn: flowDoc.turn,
          clearedUnits: flowDoc.clearedUnits,
          clearedUnitsPooled: flowDoc.clearedUnitsPooled ?? flowDoc.clearedUnits,
          unmetDemandUnits: flowDoc.unmetDemandUnits,
          unmetDemandUnitsPooled: flowDoc.unmetDemandUnitsPooled ?? flowDoc.unmetDemandUnits,
          surplusUnits: flowDoc.surplusUnits,
          surplusUnitsPooled: flowDoc.surplusUnitsPooled ?? flowDoc.surplusUnits,
          stockUnits: flowDoc.stockUnits ?? null,
          coverTurns: flowDoc.coverTurns ?? null,
        };
      }
    }

    const detail = {
      commodity,
      flows: flows && worldMarket ? flowsFromWorldMarket(flows, worldMarket) : flows,
      label: COMMODITY_LABELS[commodity],
      icon: COMMODITY_ICONS[commodity],
      colors: COMMODITY_COLORS[commodity],
      unit: COMMODITY_UNITS[commodity],
      basePrice,
      priceCapBasis: await loadPriceCapBasis(db).catch(() => null),
      globalPrice: currentPrice?.globalPrice ?? basePrice,
      // One world supply figure on every screen: the traded market. The price
      // still reads the stored figure, which leaves out background sales; it
      // is kept apart as the pricing input, never shown as world supply.
      ...worldSupplyFigures(
        { supply: currentPrice?.globalSupply ?? 0, demand: currentPrice?.globalDemand ?? 0 },
        worldMarket
      ),
      priceAttribution: currentPrice?.priceAttribution ?? null,
      scarcityBreakdown: buildScarcityBreakdown({
        scarcityMult: currentPrice?.scarcityMult,
        previousScarcityMult: history.find(
          (h: CommodityPriceHistory) =>
            h.turn < (currentPrice?.turn ?? 0) && typeof h.scarcityMult === "number"
        )?.scarcityMult,
        supply: currentPrice?.globalSupply ?? 0,
        demand: currentPrice?.globalDemand ?? 0,
        attribution: currentPrice?.priceAttribution ?? null,
        configuredMaxMove:
          priceConfigDoc?.producerScarcityMaxMove ?? priceConfigDoc?.producerPriceMaxMove,
        ...(worldMarket ? { shownSupply: worldMarket.supply } : {}),
      }),
      priceChange:
        Math.round((((currentPrice?.globalPrice ?? basePrice) - basePrice) / basePrice) * 10000) /
        100,
      annualPriceChange: (() => {
        const reference = rollingReference ?? oldestHistory;
        return computeRollingAnnualizedPercentChange({
          currentValue: currentPrice?.globalPrice ?? basePrice,
          referenceValue: reference?.globalPrice,
          turnSpan: reference ? currentTurn - reference.turn : 0,
        });
      })(),
      stateCountryMap:
        includeHeavy && commodityStateIds
          ? Object.fromEntries(
              Object.entries(stateCountryMap).filter(([stateId]) => commodityStateIds!.has(stateId))
            )
          : includeHeavy
            ? stateCountryMap
            : {},
      statePrices: includeHeavy
        ? synthesizeCompositeStatePrices(
            Object.keys(
              includeHeavy && commodityStateIds
                ? Object.fromEntries(
                    Object.entries(stateCountryMap).filter(([stateId]) =>
                      commodityStateIds!.has(stateId)
                    )
                  )
                : stateCountryMap
            ),
            filterCommodityStateMap(currentPrice?.statePrices ?? {}),
            filterCommodityStateMap(currentPrice?.stateSupply ?? {}),
            filterCommodityStateMap(currentPrice?.stateDemand ?? {}),
            currentPrice?.globalPrice ?? basePrice,
            basePrice,
            currentPrice?.nationalPrices ?? {},
            stateCountryMap,
            COMMODITIES_NATIONAL_REGIONAL_PRICE_BLEND.has(commodity)
          )
        : {},
      stateSupply: includeHeavy ? filterCommodityStateMap(currentPrice?.stateSupply ?? {}) : {},
      stateDemand: includeHeavy ? filterCommodityStateMap(currentPrice?.stateDemand ?? {}) : {},
      ...(commodity === "freight" ? { freightMode } : {}),
      ...(freightNetwork ? { freightNetwork } : {}),
      nationalPrices: includeHeavy ? (currentPrice?.nationalPrices ?? {}) : {},
      nationalSupply: nationalView?.nationalSupply ?? {},
      nationalDemand: nationalView?.nationalDemand ?? {},
      nationalBalanceSource: nationalView?.nationalBalanceSource,
      fundedCountryBooks: nationalView?.fundedCountryBooks,
      // Per-country reachable books for the map's Reachable lens (ticket
      // #1077). Heavy-only: the light payload drives the header, which does not
      // render the map. Undefined rather than {} when no book is persisted, so
      // the client can tell "not available yet" from "every market is empty".
      // A funded turn shows the funded book the price phase priced from.
      reachableBooks: nationalView?.fundedCountryBooks
        ? fundedReachableBookEntries(nationalView.fundedCountryBooks)
        : includeHeavy
          ? reachableBooksFor(reachableBooks, commodity)
          : undefined,
      turn: currentPrice?.turn ?? 0,
      history: history.map((h: CommodityPriceHistory) => {
        const world = historyWorld?.get(`${commodity}:${h.turn}`);
        return {
          turn: h.turn,
          price: h.globalPrice,
          supply: world ? world.supply : h.globalSupply,
          demand: world ? world.demand : h.globalDemand,
        };
      }),
      suppliers,
      consumers,
      topProducers,
      topConsumers,
      topProducersByCountry,
      topConsumersByCountry,
      marketingBudgets,
      // Documented realized physical-unit basis shared with the corporation
      // commodity tab (see `realizedCommodityBasis`). Same turn, same
      // geographic scope; per-corp volumes round to
      // REALIZED_COMMODITY_ROUNDING_DECIMALS decimals.
      ...(worldMarket ? { worldMarket } : {}),
      volumeSource: companyBooks ? ("settled" as const) : ("estimated" as const),
      volumeBasis: {
        basis: "realized_physical_units" as const,
        turn: currentTurn,
        roundingDecimals: REALIZED_COMMODITY_ROUNDING_DECIMALS,
        roundingTolerance: REALIZED_COMMODITY_ROUNDING_UNIT,
        extractionException: isExtractionExceptionCommodity(commodity),
        advertisingBudgetSeparate: commodity === "advertising",
      },
      demandDriver,
      syntheticDemandSources: fundedBuyerSources ?? syntheticDemandSources,
      ...(householdChannel ? { householdChannel } : {}),
      capacityByState,
      totalCapacity,
    };
    // Shown per turn, the unit company production is measured in (perTurnUnits).
    const regionalGovernmentPurchases =
      includeHeavy &&
      commodity === "healthcare_services" &&
      currentPrice &&
      nationalView?.regionalGovernmentPurchases
        ? (() => {
            const { byState, unlocated } = nationalView.regionalGovernmentPurchases;
            const visible = Object.fromEntries(
              Object.entries(byState).filter(([id]) => id in detail.stateCountryMap)
            );
            const otherRegional = Object.entries(byState).reduce(
              (sum, [id, units]) => sum + (id in visible ? 0 : units),
              0
            );
            return { turn: currentPrice.turn, byState: visible, otherRegional, unlocated };
          })()
        : null;
    const politicalAdvertising =
      includeHeavy && commodity === "advertising" && currentPrice
        ? await bankMoneyMovesCollection(db)
            .aggregate<{
              _id: string;
              orders: number;
              requested: number;
              spent: number;
              refunded: number;
            }>([
              {
                $match: {
                  kind: "political-media-order",
                  status: "applied",
                  "politicalMediaOrder.settlementPlan.plannedTurn": currentPrice.turn,
                  "politicalMediaOrder.status": "settled",
                  ...(allowedStateIds
                    ? {
                        "politicalMediaOrder.identity.countryId": {
                          $in: [...new Set([...allowedStateIds].map((id) => stateCountryMap[id]))],
                        },
                      }
                    : {}),
                },
              },
              {
                $group: {
                  _id: "$politicalMediaOrder.identity.countryId",
                  orders: { $sum: 1 },
                  requested: { $sum: "$politicalMediaOrder.identity.requestedAnchor" },
                  spent: { $sum: "$politicalMediaOrder.settlementPlan.deliveredAnchor" },
                  refunded: { $sum: "$politicalMediaOrder.settlementPlan.unfilledAnchor" },
                },
              },
              { $sort: { _id: 1 } },
            ])
            .toArray()
        : undefined;
    return { ...commodityDetailPerTurn(detail), regionalGovernmentPurchases, politicalAdvertising };
  } catch (error) {
    throw error;
  }
}
