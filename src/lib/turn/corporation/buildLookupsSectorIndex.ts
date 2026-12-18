import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { computeMarketSharePercent, shareRevenueLocal } from "@/lib/corporations/marketShare";
import {
  resolveSectorHostCurrencyCode,
  requireCurrencyRate,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { isFtaActive, type FtaCoverage, type FtaPairSet } from "@/lib/tariffs/ftaOverrides";
import type { CorporationProductInputs } from "./buildLookupsLoad";
import { sectorIdHex } from "./sectorTurnSharedCache";
import type { CommodityType } from "@/lib/constants/commodities";
import type { SourcingNetworkDoc } from "@/lib/logistics/sourcingLedger";
import { readFreightBillingSnapshot } from "@/lib/logistics/freightBillingSnapshot";
import { ownRouteKey, recordedGroupRouteMembers } from "@/lib/market/internalSupply/rules";
import type { CommodityPrice } from "@/lib/db/types";

function add<K>(totals: Map<K, number>, key: K, amount: number) {
  totals.set(key, (totals.get(key) ?? 0) + amount);
}

function ftaShares<K>(totals: Map<K, { all: number; partner: number }>) {
  return new Map(
    [...totals].filter(([, row]) => row.all > 0).map(([key, row]) => [key, row.partner / row.all])
  );
}

function addForeign<K>(
  totals: Map<K, { all: number; partner: number }>,
  key: K,
  amount: number,
  partner: boolean
) {
  const row = totals.get(key) ?? { all: 0, partner: 0 };
  row.all += amount;
  if (partner) row.partner += amount;
  totals.set(key, row);
}

export function indexCorporationTurnSectors({
  indexSectors,
  corpById,
  stateCountryMap,
  exchangeRatesByCurrency,
  activeFtaPairs,
  sumActiveRevenue,
  prepareSector,
}: {
  indexSectors: CorporationProductInputs["indexSectors"];
  corpById: ReadonlyMap<string, Corporation>;
  stateCountryMap: ReadonlyMap<string, string>;
  exchangeRatesByCurrency: ReadonlyMap<CurrencyCode, number>;
  activeFtaPairs: FtaPairSet;
  sumActiveRevenue: boolean;
  prepareSector: (sector: CorporateSector) => void;
}) {
  const localTotals = new Map<string, number>();
  const nationalTotals = new Map<string, number>();
  const corpNationalTotals = new Map<string, number>();
  const shareIds: string[] = [];
  const shareLocals: string[] = [];
  const shareNationals: string[] = [];
  const shareCorpNationals: string[] = [];
  const shareAnchors: number[] = [];
  const corporateDailyAnchorByCountry = new Map<string, number>();
  const foreignByCountry = new Map<CountryId, { all: number; partner: number }>();
  const foreignBySector = new Map<string, { all: number; partner: number }>();
  const sectorPresenceKeys = new Set<string>();
  const sectorsByCorp = indexSectors((sector, corpId) => {
    prepareSector(sector);
    const id = sectorIdHex(sector._id);
    const corp = corpById.get(corpId);
    const stateCountry = stateCountryMap.get(sector.stateId);
    const country = (sector.countryId ?? stateCountry) as CountryId | undefined;
    const lane = sector.sectorType;
    const local = `${sector.stateId}::${lane}`;
    const national = country ? `${country}::${lane}` : "";
    const corpNational = country && corpId ? `${corpId}::${national}` : "";
    const hostCode = resolveSectorHostCurrencyCode({ countryId: country }, corp);
    const hostRate = hostCode
      ? requireCurrencyRate(hostCode, exchangeRatesByCurrency.get(hostCode))
      : 1;
    const anchor = readCorpEconomicAnchor(shareRevenueLocal(sector), hostCode, hostRate);
    add(localTotals, local, anchor);
    if (stateCountryMap.has(sector.stateId) && national) add(nationalTotals, national, anchor);
    if (corpNational) add(corpNationalTotals, corpNational, anchor);
    shareIds.push(id);
    shareLocals.push(local);
    shareNationals.push(national);
    shareCorpNationals.push(corpNational);
    shareAnchors.push(anchor);

    if (
      sumActiveRevenue &&
      country &&
      !sector.mothballed &&
      !sector.embargoSuspended &&
      Number.isFinite(sector.revenue) &&
      sector.revenue > 0
    ) {
      // The extraction scale uses the national currency and nameplate revenue.
      const currency =
        ("hostCurrencyCode" in sector
          ? (sector.hostCurrencyCode as CurrencyCode | undefined)
          : undefined) ??
        COUNTRY_CURRENCY_MAP[country] ??
        "USD";
      const rate = exchangeRatesByCurrency.get(currency as CurrencyCode);
      const dailyAnchor = readCorpEconomicAnchor(
        sector.revenue,
        currency,
        rate && Number.isFinite(rate) && rate > 0 ? rate : 1
      );
      if (dailyAnchor > 0) add(corporateDailyAnchorByCountry, country, dailyAnchor);
    }

    const sectorCountry = sector.countryId as CountryId;
    if (corp && sectorCountry !== corp.countryId) {
      sectorPresenceKeys.add(`${sectorCountry}:${corp.countryId}:${lane}`);
      sectorPresenceKeys.add(`${sectorCountry}:corp:${corpId}:${lane}`);
      if (sector.revenue > 0) {
        const partner = isFtaActive(activeFtaPairs, sectorCountry, corp.countryId);
        addForeign(foreignByCountry, sectorCountry, sector.revenue, partner);
        addForeign(foreignBySector, `${sectorCountry}:${lane}`, sector.revenue, partner);
      }
    }
  });

  const marketShareBySectorId = new Map<string, number>();
  const nationalDominanceShareBySectorId = new Map<string, number>();
  for (let i = 0; i < shareIds.length; i++) {
    const id = shareIds[i];
    const anchor = shareAnchors[i];
    marketShareBySectorId.set(
      id,
      computeMarketSharePercent(anchor, localTotals.get(shareLocals[i]) ?? 0)
    );
    nationalDominanceShareBySectorId.set(
      id,
      computeMarketSharePercent(
        corpNationalTotals.get(shareCorpNationals[i]) ?? 0,
        nationalTotals.get(shareNationals[i]) ?? 0
      )
    );
  }
  const corpHqByCorpId = new Map<string, CountryId>();
  for (const [id, corp] of corpById) corpHqByCorpId.set(id, corp.countryId);
  const ftaCoverage: FtaCoverage = {
    byCountryEconomyWide: ftaShares(foreignByCountry),
    bySectorType: ftaShares(foreignBySector),
    corpHqByCorpId,
    pairs: activeFtaPairs,
  };
  return {
    sectorsByCorp,
    marketShareBySectorId,
    nationalDominanceShareBySectorId,
    corporateDailyAnchorByCountry,
    ftaCoverage,
    sectorPresenceKeys,
  };
}

export function buildNetworkRouteLookups(input: {
  doc: SourcingNetworkDoc | undefined;
  corporations: readonly Corporation[];
  commodityPrices: readonly CommodityPrice[];
  moneyWiringEnabled?: boolean;
  canonicalFreightBillingEnabled?: boolean;
}) {
  const { doc, corporations, commodityPrices } = input;
  const landedPremiumByState = new Map<string, Map<CommodityType, number>>();
  const freightChargesByDestState = new Map<string, Map<CommodityType, number>>();
  const freightHaulRevenueByOriginState = new Map<string, number>();
  const freightDemandByDestState = new Map<string, Map<CommodityType, number>>();
  const freightUnitPriceByDestState = new Map<string, Map<CommodityType, number>>();
  const freightSupplyByOriginState = new Map<string, number>();
  const ownRouteDeliveredByKey = new Map<string, number>();
  const ownRouteFreightByCorp = new Map<string, Map<string, Map<CommodityType, number>>>();
  let ownRouteGroupMembersByRoot = new Map<string, Set<string>>();
  const routes = doc?.ownRouteDelivered ?? [];
  const routeCorpIds: string[] = [];
  for (const r of routes) {
    if (input.canonicalFreightBillingEnabled) routeCorpIds.push(r.corporationId);
    if (typeof r.units === "number" && r.units > 0) {
      const key = ownRouteKey(r.commodity, r.corporationId, r.originStateId, r.destStateId);
      ownRouteDeliveredByKey.set(key, (ownRouteDeliveredByKey.get(key) ?? 0) + r.units);
    }
    if (input.canonicalFreightBillingEnabled) {
      const charge = r.freightCharge;
      if (typeof charge === "number" && Number.isFinite(charge) && charge > 0) {
        let byDest = ownRouteFreightByCorp.get(r.corporationId);
        if (!byDest) ownRouteFreightByCorp.set(r.corporationId, (byDest = new Map()));
        let byCommodity = byDest.get(r.destStateId);
        if (!byCommodity) byDest.set(r.destStateId, (byCommodity = new Map()));
        byCommodity.set(r.commodity, (byCommodity.get(r.commodity) ?? 0) + charge);
      }
    }
  }
  if (input.canonicalFreightBillingEnabled) {
    ownRouteGroupMembersByRoot = recordedGroupRouteMembers(
      corporations.map((corp) => ({
        id: corp._id.toString(),
        totalShares: corp.totalShares,
        holders: (corp.shareholders ?? []).map((holder) => ({
          corporationId: holder.corporationId?.toString(),
          shares: holder.shares,
        })),
        policy: corp.internalSupplyPolicy,
      })),
      routeCorpIds
    );
  }
  if (input.moneyWiringEnabled && doc?.landedPremiums) {
    for (const [stateId, byCommodity] of Object.entries(doc.landedPremiums)) {
      const m = new Map<CommodityType, number>();
      for (const [commodity, premium] of Object.entries(byCommodity)) {
        if (typeof premium === "number" && premium > 0) m.set(commodity as CommodityType, premium);
      }
      if (m.size > 0) landedPremiumByState.set(stateId, m);
    }
  }
  if (input.canonicalFreightBillingEnabled) {
    const priceBookByCommodity = new Map(commodityPrices.map((cp) => [cp.commodity, cp]));
    for (const [stateId, byCommodity] of Object.entries(doc?.freightCharges ?? {})) {
      const m = new Map<CommodityType, number>();
      for (const [commodity, charge] of Object.entries(byCommodity)) {
        if (typeof charge === "number" && charge > 0) m.set(commodity as CommodityType, charge);
      }
      if (m.size > 0) freightChargesByDestState.set(stateId, m);
      const prices = new Map<CommodityType, number>();
      for (const commodity of m.keys()) {
        const book = priceBookByCommodity.get(commodity);
        const price = book?.statePrices?.[stateId] ?? book?.globalPrice;
        if (typeof price === "number" && price > 0) prices.set(commodity, price);
      }
      if (prices.size > 0) freightUnitPriceByDestState.set(stateId, prices);
    }
    for (const [stateId, revenue] of Object.entries(doc?.freightHaulRevenue ?? {})) {
      if (typeof revenue === "number" && revenue > 0)
        freightHaulRevenueByOriginState.set(stateId, revenue);
    }
    const billingSnapshot = readFreightBillingSnapshot(doc, commodityPrices);
    for (const [stateId, demand] of billingSnapshot.demandByDestState)
      freightDemandByDestState.set(stateId, demand);
    for (const [stateId, supply] of billingSnapshot.supplyByOriginState)
      freightSupplyByOriginState.set(stateId, supply);
  }
  return {
    landedPremiumByState,
    freightChargesByDestState,
    freightHaulRevenueByOriginState,
    freightDemandByDestState,
    freightUnitPriceByDestState,
    freightSupplyByOriginState,
    ownRouteDeliveredByKey,
    ownRouteFreightByCorp,
    ownRouteGroupMembersByRoot,
  };
}
