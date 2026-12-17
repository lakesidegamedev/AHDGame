/**
 * Finalize internal input discounts after actual plant consumption is known,
 * before corporation income, taxes and dividends. Each sector runs once.
 */
import { processSector, type SectorTurnEnv, type SectorTurnResult } from "./sectorTurn";
import {
  fxRateForCurrencyFromMap,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { settleConsumedInternalDiscounts } from "@/lib/market/internalSupply/rules";
import { settleGroupDiscounts } from "@/lib/corporations/groups/rules/discounts";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { sectorIdHex } from "./sectorTurnSharedCache";
import type { CommodityType } from "@/lib/constants/commodities";

/** Shared empty maps: most sectors consume no internal supply and no group output. */
const NO_INPUT_UNITS: ReadonlyMap<CommodityType, number> = new Map();
const NO_OUTPUT_UNITS: ReadonlyMap<string, number> = new Map();

export function prepareInternalSupplySectorResults(
  env: SectorTurnEnv
): Map<string, SectorTurnResult> | undefined {
  const trades = env.market.internalSupplyTrades ?? [];
  const groupReceipts = env.market.groupSupplyReceipts ?? [];
  if (!trades.length && !groupReceipts.some((r) => (r.discount ?? 0) > 0)) return undefined;
  const results = new Map<string, SectorTurnResult>();
  const targets = new Map<string, Set<string>>();
  const addTarget = (corpId: string, sectorId: string) => {
    const ids = targets.get(corpId) ?? new Set<string>();
    ids.add(sectorId);
    targets.set(corpId, ids);
  };
  if (env.isFunded) {
    for (const trade of trades) {
      addTarget(trade.buyerCorpId, trade.buyerSectorId);
      addTarget(trade.supplierCorpId, trade.supplierSectorId);
    }
    for (const receipt of groupReceipts) {
      addTarget(receipt.buyerId, receipt.buyerSectorId);
      addTarget(receipt.supplierId, receipt.supplierSectorId);
    }
  }

  // The corporation loop reuses these results so labour and update collectors run once.
  env.market.internalSupplyDiscountCostBySectorId = undefined;
  for (const corp of env.lookups.corporations) {
    const corpId = sectorIdHex(corp._id);
    const ids = targets.get(corpId);
    if (env.isFunded && !ids) continue;
    const sectors = env.lookups.sectorsByCorp.get(corpId) ?? [];
    let remaining = ids?.size;
    for (const sector of sectors) {
      const sectorId = sectorIdHex(sector._id);
      if (ids && !ids.has(sectorId)) continue;
      const sectorCurrencyCode = resolveSectorHostCurrencyCode(sector, corp);
      results.set(
        sectorId,
        processSector(
          env,
          corp,
          sector,
          sectors.length,
          sectorCurrencyCode,
          fxRateForCurrencyFromMap(sectorCurrencyCode, env.lookups.exchangeRatesByCurrency),
          false,
          false,
          undefined,
          sectorId,
          corpId
        )
      );
      if (remaining !== undefined && --remaining === 0) break;
    }
  }
  const consumption = new Map<string, ReadonlyMap<CommodityType, number>>();
  const groupOutputs = new Map<string, ReadonlyMap<string, number>>();
  const consumptionFor = (id: string) => {
    if (!consumption.has(id))
      consumption.set(id, results.get(id)?.internalSupplyInputUnits ?? NO_INPUT_UNITS);
  };
  const outputFor = (id: string) => {
    if (!groupOutputs.has(id))
      groupOutputs.set(id, results.get(id)?.groupSupplyOutputUnits ?? NO_OUTPUT_UNITS);
  };
  for (const trade of trades) consumptionFor(trade.buyerSectorId);
  for (const receipt of groupReceipts) {
    consumptionFor(receipt.buyerSectorId);
    outputFor(receipt.supplierSectorId);
  }
  const costs = settleConsumedInternalDiscounts(
    trades,
    consumption,
    TURNS_PER_DAY,
    env.market.internalSupplyCommittedInputsBySectorId
  );
  for (const [id, cost] of settleGroupDiscounts(
    groupReceipts,
    consumption,
    env.market.groupSupplyCommittedInputsBySector,
    groupOutputs,
    env.market.groupSupplyCommittedOutputsBySector
  ))
    costs.set(id, (costs.get(id) ?? 0) + cost);
  env.market.internalSupplyDiscountCostBySectorId = costs;
  for (const [id, cost] of costs)
    if (cost !== 0) results.get(id)?.applyInternalSupplyDiscount?.(cost);
  return results;
}
