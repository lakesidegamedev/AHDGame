import {
  getNationalCommodityBalance,
  type CommodityBalance,
} from "@/lib/commodity-map/nationalBalances";
import type { CommodityType } from "@/lib/constants/commodities";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";

type BalanceSource = Pick<
  CommodityPrice,
  | "commodity"
  | "globalSupply"
  | "globalDemand"
  | "stateSupply"
  | "stateDemand"
  | "nationalSupply"
  | "nationalDemand"
>;

export function buildSectorCommodityBalances(
  commodityPrices: readonly BalanceSource[],
  stateId: string,
  countryId: string,
  stateCountryMap: ReadonlyMap<string, string>
) {
  const globalBalances = new Map<CommodityType, CommodityBalance>();
  const nationalBalancesByCountry = new Map<string, Map<CommodityType, CommodityBalance>>();
  const stateBalances = new Map<CommodityType, CommodityBalance>();
  const countryBalances = new Map<CommodityType, CommodityBalance>();
  if (commodityPrices.length > 0) nationalBalancesByCountry.set(countryId, countryBalances);

  for (const cp of commodityPrices) {
    globalBalances.set(cp.commodity, { supply: cp.globalSupply, demand: cp.globalDemand });
    stateBalances.set(cp.commodity, {
      supply: cp.stateSupply[stateId] ?? 0,
      demand: cp.stateDemand[stateId] ?? 0,
    });
    countryBalances.set(cp.commodity, getNationalCommodityBalance(cp, countryId, stateCountryMap));
  }

  return { globalBalances, nationalBalancesByCountry, stateBalances };
}

export function sectorTariffBlendPercentages(blend: {
  globalWeight: number;
  nationalWeight: number;
  localWeight: number;
}) {
  return {
    global: Math.round(blend.globalWeight * 10000) / 100,
    national: Math.round(blend.nationalWeight * 10000) / 100,
    local: Math.round(blend.localWeight * 10000) / 100,
  };
}
