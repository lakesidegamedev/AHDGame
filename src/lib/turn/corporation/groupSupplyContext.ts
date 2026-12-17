import { commodityMixWeights, mixWeightFor } from "@/lib/market/rules/commodityMixWeights";
import { priceRealizationFactor } from "@/lib/market/priceRealization";
/** Group supply uses existing turn snapshots and adds no per-corporation queries or cash transfers. */
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { resolveGroupRows } from "@/lib/corporations/groups/groupMembership";
import { CEO_ARCHETYPE_MODIFIERS } from "@/lib/npp/ceoArchetype";
import { groupOperator } from "@/lib/corporations/groups/operator";
import { computeSupplyAgreementSectorDemand } from "@/lib/corporations/groups/rules/inputDemand";
import {
  createStrategyRatesLookup,
  getEffectiveStrategyRates,
} from "@/lib/constants/sectorStrategies";
import { FREIGHT_CLASS_BY_COMMODITY, freightTeuPerUnitHop } from "@/lib/logistics/freightClass";
import {
  COMMODITY_BASE_PRICES,
  COMMODITY_TYPES,
  eraScaledBasePrices,
  plantsSupplyScaledUnits,
  embargoSupplyFactorFor,
  type CommodityType,
} from "@/lib/constants/commodities";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import {
  fxRateForCorpFromMap,
  fxRateForCurrencyFromMap,
  resolveSectorHostCurrencyCode,
  corpCapitalToAnchor,
} from "@/lib/currency/corporationCapital";
import { getNppCashFloorAnchor } from "@/lib/turn/npp/nppCashReserve";
import type { CorporationLookups } from "./types";
import type { SettleableSupplyAgreement } from "./settleSupplyAgreements";
import type { computeClearingFactors } from "@/lib/market/clearing";
import type { CoordinationBuyer } from "@/lib/corporations/groups/rules/marketCoordination";
export function buildGroupSupplyContext(
  lookups: CorporationLookups,
  turn: number,
  agreements: readonly SettleableSupplyAgreement[] = [],
  membership?: import("@/lib/corporations/groups/groupMembership").GroupMembership,
  clearingSellers?: ReadonlyMap<string, string>
): NonNullable<Parameters<typeof computeClearingFactors>[0]["groupSupply"]> {
  const groups = membership ?? resolveGroupRows(lookups.corporations);
  const members = lookups.corporations.flatMap((c) => {
    const rootId = groups.rootByCorpId.get(c._id.toString());
    const root = rootId ? lookups.corpById.get(rootId) : undefined;
    if (
      !rootId ||
      !root ||
      root.subsidiaryFormalizedAtTurn != null ||
      root.countryOwnerId ||
      root.suspended ||
      root.ceoVacant ||
      !root.ceoId ||
      !groups.membersByRootId.has(rootId)
    )
      return [];
    const cash = corpCapitalToAnchor(
      c.liquidCapital ?? 0,
      c.liquidCurrencyCode,
      fxRateForCorpFromMap(c, lookups.exchangeRatesByCurrency)
    );
    // Protect a full turn of operating commitments in addition to the NPP reserve.
    const costs = (lookups.sectorsByCorp.get(c._id.toString()) ?? []).reduce((sum, sector) => {
      const sectorCurrencyCode = resolveSectorHostCurrencyCode(sector, c);
      const revenue = readCorpEconomicAnchor(
        sector.realizedRevenue ?? sector.revenue,
        sectorCurrencyCode,
        fxRateForCurrencyFromMap(sectorCurrencyCode, lookups.exchangeRatesByCurrency)
      );
      return sum + Math.max(0, (revenue * (1 - (sector.profitMargin ?? 0) / 100)) / TURNS_PER_DAY);
    }, 0);
    return [
      {
        ...groupOperator(c, rootId),
        cashAvailableAnchor: Math.max(
          0,
          cash -
            Math.max(0, costs) -
            (c.ceoType === "npp"
              ? getNppCashFloorAnchor(
                  lookups.preset,
                  Math.max(...Object.values(CEO_ARCHETYPE_MODIFIERS).map((m) => m.cashFloorMult))
                )
              : 0)
        ),
        preference: c.groupReceiving,
        supplyDiscount: root.groupManagement?.supplyDiscount,
      },
    ];
  });
  const activeRoots = new Set(
    lookups.corporations
      .filter((c) => c.groupManagement?.supplyPolicy === "members")
      .map((c) => c._id.toString())
  );
  const forecastByRoot = new Map<
    string,
    import("@/lib/corporations/groups/rules/forecast").GroupForecastBasis
  >();
  for (const [rootId, memberIds] of groups.membersByRootId) {
    if (!members.some((m) => m.rootId === rootId)) continue;
    forecastByRoot.set(rootId, {
      rootId,
      turn,
      memberIds,
      cashByMember: Object.fromEntries(
        members.filter((m) => m.rootId === rootId).map((m) => [m.id, m.cashAvailableAnchor])
      ),
      books: [],
      complete: true,
    });
  }
  const buyersByCommodity = new Map<CommodityType, CoordinationBuyer[]>();
  const locationBySector = new Map<string, { countryId: string; stateId: string }>();
  const physicalBySectorCommodity = new Map<string, Map<CommodityType, number>>();
  const contractedByBuyer = new Map<string, Map<string, number>>();
  for (const agreement of agreements) {
    const rows = contractedByBuyer.get(agreement.buyerCorpId) ?? new Map<string, number>();
    const key = agreement.stateId
      ? agreement.commodity + "@" + agreement.stateId
      : agreement.commodity;
    rows.set(key, (rows.get(key) ?? 0) + agreement.volumeCap);
    contractedByBuyer.set(agreement.buyerCorpId, rows);
  }
  // The era price table is one object per world, not one per sector.
  const basePrices = eraScaledBasePrices(lookups.eraUnitScale);
  // Public freight rate per unit per state-line crossing, per-turn anchor money,
  // so a cross-region group lane pays what the sourcing pass would have charged
  // to haul the same goods into that state.
  const freightUnitChargePerHopByCommodity = new Map<CommodityType, number>();
  {
    const freightUnitPrice =
      COMMODITY_BASE_PRICES.freight *
      (lookups.priceRatioByCommodity.get("freight" as CommodityType) ?? 1);
    for (const commodity of COMMODITY_TYPES) {
      const freightClass = FREIGHT_CLASS_BY_COMMODITY[commodity];
      if (!freightClass) continue;
      const perHop = (freightUnitPrice * freightTeuPerUnitHop(freightClass)) / TURNS_PER_DAY;
      if (perHop > 0) freightUnitChargePerHopByCommodity.set(commodity, perHop);
    }
  }
  // `null` means buildCorporationLookups skipped the trade graph because the
  // world has open postwar trade (no block embargoes or funded tariffs).
  const tradeOpen = lookups.tradeRoutes
    ? (commodity: CommodityType, fromCountryId: string, toCountryId: string) =>
        lookups.tradeRoutes!.affinityFor(commodity, fromCountryId as never, toCountryId as never) >
        0
    : lookups.tradeRoutes === null
      ? () => true
      : undefined;
  const ratesFor = createStrategyRatesLookup(
    turn,
    lookups.preset,
    lookups.hardwareInputReliefStartTurn
  );
  for (const [corpId, sectors] of lookups.sectorsByCorp) {
    const corp = lookups.corpById.get(corpId);
    if (!corp || corp.suspended) continue;
    const contracted = contractedByBuyer.get(corpId);
    for (const sector of sectors) {
      const sectorId = sector._id.toString();
      const countryId =
        lookups.stateCountryMap?.get(sector.stateId) ?? sector.countryId ?? corp.countryId ?? "";
      const sectorCurrencyCode = resolveSectorHostCurrencyCode(sector, corp);
      const revenueAnchor = readCorpEconomicAnchor(
        sector.revenue,
        sectorCurrencyCode,
        fxRateForCurrencyFromMap(sectorCurrencyCode, lookups.exchangeRatesByCurrency)
      );
      const demand = computeSupplyAgreementSectorDemand({
        ratesFor,
        preset: lookups.preset,
        hardwareInputReliefStartTurn: lookups.hardwareInputReliefStartTurn,
        sector: {
          corporationId: corpId,
          sectorType: sector.sectorType,
          revenueAnchor,
          strategyId: sector.strategyId,
          transitionFromStrategyId: sector.transitionFromStrategyId,
          transitionStartTurn: sector.transitionStartTurn,
          productionPolicyLevel: sector.productionPolicyLevel,
          producedUnits: sector.producedUnits,
          capacityUnits: sector.operatingCapacityUnits ?? sector.capitalStock,
          mothballed: sector.mothballed,
          isNatcorp: !!corp.countryOwnerId,
        },
        currentTurn: turn,
        unitScale: lookups.eraUnitScale,
        plantsEnabled: true,
      });
      for (const [commodity, units] of demand) {
        if (commodity.includes("@")) continue;
        // State-addressed obligations consume their lane before a corporation-wide obligation.
        let commitment = 0;
        if (contracted) {
          for (const key of [commodity + "@" + sector.stateId, commodity]) {
            const remaining = contracted.get(key) ?? 0;
            const take = Math.min(Math.max(0, units - commitment), remaining);
            commitment += take;
            contracted.set(key, Math.max(0, remaining - take));
          }
        }
        const rows = buyersByCommodity.get(commodity as CommodityType) ?? [];
        rows.push({
          sectorId,
          memberId: corpId,
          countryId,
          stateId: sector.stateId,
          requiredUnits: units,
          contractedUnits: commitment,
          publicPriceFactor: priceRealizationFactor(
            lookups.reachableInputPriceRatiosByCountry
              ?.get(countryId)
              ?.get(commodity as CommodityType) ??
              lookups.priceRatioByCommodity.get(commodity as CommodityType)
          ),
        });
        buyersByCommodity.set(commodity as CommodityType, rows);
      }
      // Every plant can consume a contracted input. Only sellers entering
      // this clearing pass need a location and a physical output split.
      if (clearingSellers && !clearingSellers.has(sectorId)) continue;
      locationBySector.set(sectorId, { countryId, stateId: sector.stateId });
      const rates = getEffectiveStrategyRates(
        sector.sectorType,
        sector.strategyId ?? "standard",
        sector.transitionFromStrategyId,
        sector.transitionStartTurn,
        turn,
        lookups.preset
      );
      const output = plantsSupplyScaledUnits({
        producedUnits: sector.mothballed ? 0 : sector.producedUnits,
        isNatcorp: !!corp.countryOwnerId,
        embargoSupplyFactor: embargoSupplyFactorFor(sector),
      });
      const byCommodity = new Map<CommodityType, number>();
      const weights = commodityMixWeights(rates.supply ?? {}, basePrices);
      for (const commodity of Object.keys(rates.supply ?? {}) as CommodityType[])
        byCommodity.set(commodity, Math.max(0, output ?? 0) * mixWeightFor(weights, commodity));
      physicalBySectorCommodity.set(sectorId, byCommodity);
    }
  }
  return {
    turn,
    activeRoots,
    localInputAvailabilityByState: lookups.stateInputAvailabilityByState,
    localBalancesByState: lookups.rawStateBalances,
    forecastByRoot,
    members,
    buyersByCommodity,
    locationBySector,
    freightUnitChargePerHopByCommodity,
    tradeOpen,
    physicalBySectorCommodity,
    receipts: [],
    committedOutputBySector: members.some(
      (m) => activeRoots.has(m.rootId) && (m.supplyDiscount ?? 0) > 0
    )
      ? new Map()
      : undefined,
    availabilityBySector: new Map(),
    inputAllocationsBySector: new Map(),
  };
}
