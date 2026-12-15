/**
 * Thin DB shell that runs the portable stock-holding retail rules during a
 * funded corporation turn when gameConfig.retailV2Enabled is true.
 * Batches all reads and writes with tight projections (zero per-row queries).
 */
import type { Db, ObjectId, AnyBulkWriteOperation } from "mongodb";
import { logger } from "@/lib/observability/logger";
import type { CommodityType } from "@/lib/constants/commodities";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { withSessionDb } from "@/lib/db/sessionDb";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { supplyAgreementsCollection } from "@/lib/db/repositories/supplyAgreements";
import type { CorporateSector } from "@/lib/db/types/corporation";
import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";
import type { SupplyAgreement } from "@/lib/db/types/supplyAgreement";
import type { ProducerTradeReceipt } from "@/lib/market/producerMarket/producerQuotes";
import { outputOfferId } from "@/lib/market/producerMarket/productionInputOrders";
import {
  backgroundStoreOffers,
  traceStoreDeliveries,
  type PreviewDeliveries,
} from "./rules/stock/paidDeliveries";
import type { StoreSales } from "@/lib/market/producerMarket/storeSalesRules";
import { loadRetailPolicyByCountry } from "@/lib/politicalEconomy/retailPolicyLoader";
import type { RetailPolicyInputs } from "./rules/stock/turn";
import {
  applyStockRetailTurn,
  type LiveRetailSectorInput,
  type LiveRetailSwitchConfig,
  type LiveStockRetailTurnResult,
} from "./rules/stock/liveAdapter";
import type { SupplyContract, WholesaleSupplier } from "./rules/stock/contracts";
import { STORE_GOODS, type GoodMap, type StateBudgets, type StoreGood } from "./rules/stock/types";
import type { ConglomerateScopeEffect } from "./rules/stock/conglomerateScope";

const STORE_GOOD_SET: ReadonlySet<string> = new Set(STORE_GOODS);

export interface StockRetailTurnRunResult {
  byCountry: Record<string, LiveStockRetailTurnResult>;
  updatedSectors: number;
}

/**
 * Executes the stock-holding retail turn across all countries with retail sites
 * using projected batch reads and one atomic batch of shelf updates per country.
 */
export async function runStockRetailTurn(input: {
  db: Db;
  worldEpoch: string;
  turn: number;
  config: LiveRetailSwitchConfig;
  scopeByCorp?: ReadonlyMap<string, ConglomerateScopeEffect>;
  deliveriesByCountry: ReadonlyMap<string, PreviewDeliveries>;
  backgroundOffers?: ReadonlyMap<string, StoreGood>;
  budgetsByCountry: Readonly<Record<string, StateBudgets>>;
  wholesaleByCountry: Readonly<Record<string, Readonly<Record<StoreGood, number>>>>;
  inputPricesByCountry: Readonly<Record<string, Readonly<Partial<Record<CommodityType, number>>>>>;
  inputAvailabilityByCountry: Readonly<
    Record<string, Readonly<Partial<Record<CommodityType, number>>>>
  >;
  policyByCountry?: Readonly<Record<string, RetailPolicyInputs>>;
}): Promise<StockRetailTurnRunResult> {
  if (input.config.retailV2Enabled !== true) {
    return { byCountry: {}, updatedSectors: 0 };
  }

  const sectorsCol = corporateSectorsCollection<CorporateSector>(input.db);
  const [retailDocs, producerDocs, agreementDocs] = await Promise.all([
    sectorsCol
      .find(
        { sectorType: "retail", mothballed: { $ne: true } },
        {
          projection: {
            corporationId: 1,
            countryId: 1,
            stateId: 1,
            strategyId: 1,
            capitalStock: 1,
            activeCapacityPercent: 1,
            retailConfig: 1,
            retailStockState: 1,
          },
        }
      )
      .toArray(),
    sectorsCol
      .find(
        {
          sectorType: { $in: ["agriculture", "manufacturing", "technology"] },
          mothballed: { $ne: true },
        },
        {
          projection: {
            corporationId: 1,
            sectorType: 1,
            displayName: 1,
            profitMargin: 1,
            sellToRetailPool: 1,
          },
        }
      )
      .toArray(),
    supplyAgreementsCollection<SupplyAgreement>(input.db)
      .find(
        {
          status: { $in: ["active", "cancelling"] },
          commodity: { $in: [...STORE_GOODS] },
        },
        {
          projection: {
            supplierCorpId: 1,
            buyerCorpId: 1,
            commodity: 1,
            volumeCap: 1,
            volumeMode: 1,
            outputShare: 1,
            pricePremium: 1,
          },
        }
      )
      .toArray(),
  ]);

  if (retailDocs.length === 0) return { byCountry: {}, updatedSectors: 0 };

  const retailByCountry = new Map<string, typeof retailDocs>();
  for (const s of retailDocs) {
    const list = retailByCountry.get(s.countryId) ?? [];
    list.push(s);
    retailByCountry.set(s.countryId, list);
  }

  const producerByOffer = new Map<
    string,
    { site: (typeof producerDocs)[number]; good: StoreGood }
  >();
  for (const site of producerDocs) {
    for (const good of STORE_GOODS)
      producerByOffer.set(outputOfferId(site._id.toString(), good), { site, good });
  }

  const byCountry: Record<string, LiveStockRetailTurnResult> = {};
  let updatedSectors = 0;
  const v2Enabled = input.config.politicalEconomyV2Enabled === true;

  for (const [countryId, countryRetail] of retailByCountry) {
    const alreadySettled = (s: CorporateSector) =>
      s.retailStockState?.worldEpoch === input.worldEpoch && s.retailStockState.turn >= input.turn;
    if (countryRetail.every(alreadySettled)) continue;
    // Reallocating a whole country's budget to only its unfinished stores would spend it twice.
    if (countryRetail.some(alreadySettled)) {
      logger.error("stockRetailTurn", "Skipped a partially settled retail preview", undefined, {
        countryId,
        turn: input.turn,
      });
      continue;
    }
    const budgets = input.budgetsByCountry[countryId] ?? {};
    const stateIds = [
      ...new Set([...Object.keys(budgets), ...countryRetail.map((s) => s.stateId)]),
    ].sort();
    const wholesale = input.wholesaleByCountry[countryId] ?? {
      food: 1,
      consumer_goods: 1,
      electronics: 1,
    };
    const inputPrices = input.inputPricesByCountry[countryId] ?? {};
    const inputAvailability = input.inputAvailabilityByCountry[countryId] ?? {};
    const policy = v2Enabled ? input.policyByCountry?.[countryId] : undefined;

    const sectors: LiveRetailSectorInput[] = countryRetail.map((s) => {
      const activeFrac = Math.min(1, Math.max(0, (s.activeCapacityPercent ?? 100) / 100));
      const corpId = s.corporationId.toString();
      return {
        sectorId: s._id.toString(),
        corporationId: corpId,
        stateId: s.stateId,
        strategyId: s.strategyId,
        capacityUnits: Math.max(0, (s.capitalStock ?? 0) * activeFrac),
        retailConfig: s.retailConfig,
        retailStockState: s.retailStockState,
        ownerDistinctSectorTypes: input.scopeByCorp?.get(corpId)?.distinctSectorTypes,
      };
    });

    const deliveries = input.deliveriesByCountry.get(countryId);
    const suppliers: WholesaleSupplier[] = [];
    const supplierIdsByCorpGood = new Map<string, string[]>();
    for (const [offerId, units] of deliveries?.storeUnitsByOffer ?? []) {
      const source = producerByOffer.get(offerId);
      if (!source) {
        const good = input.backgroundOffers?.get(offerId);
        if (!good) continue;
        // A paid import can supply the open pool. It has no company owner,
        // captive outlets or supply agreements. No simulated producer margin.
        suppliers.push({
          id: offerId,
          name: "Background imports",
          good,
          outputUnits: units,
          askPrice: wholesale[good],
          unitCost: wholesale[good],
          sellToRetailPool: true,
        });
        continue;
      }
      const { site: p, good } = source;
      const supId = `${p._id.toString()}:${good}`;
      const price = wholesale[good];
      const marginPct =
        typeof p.profitMargin === "number" && Number.isFinite(p.profitMargin) ? p.profitMargin : 35;
      const unitCost = v2Enabled
        ? price * Math.max(0.35, Math.min(0.98, 1 - marginPct / 100))
        : price * 0.65;
      suppliers.push({
        id: supId,
        name: p.displayName ?? p.sectorType,
        ownerId: p.corporationId.toString(),
        good,
        outputUnits: units,
        askPrice: price,
        unitCost,
        sellToRetailPool: p.sellToRetailPool !== false,
      });
      const key = `${p.corporationId.toString()}|${good}`;
      const list = supplierIdsByCorpGood.get(key) ?? [];
      list.push(supId);
      supplierIdsByCorpGood.set(key, list);
    }

    // Direct purchases share the household budget but cannot supply a shelf,
    // a captive store or a contract. Keep them out of the producer index.
    for (const good of STORE_GOODS) {
      const units = deliveries?.directUnits[good];
      if (!units) continue;
      suppliers.push({
        id: "direct:" + good,
        name: "Direct sales",
        good,
        outputUnits: units,
        askPrice: wholesale[good],
        unitCost: wholesale[good],
        sellToRetailPool: false,
      });
    }

    const contracts: SupplyContract[] = [];
    for (const ag of agreementDocs) {
      if (!STORE_GOOD_SET.has(ag.commodity)) continue;
      const good = ag.commodity as StoreGood;
      const supKey = `${ag.supplierCorpId.toString()}|${good}`;
      const supIds = supplierIdsByCorpGood.get(supKey);
      if (!supIds?.length) continue;
      const mode = ag.volumeMode === "output_share" ? "output_share" : "fixed_units";
      const val =
        mode === "output_share"
          ? Math.min(1, Math.max(0.01, ag.outputShare ?? 1))
          : Math.max(0, ag.volumeCap) / supIds.length;
      for (const supId of supIds) {
        contracts.push({
          id: `${ag._id?.toString() ?? "ag"}:${supId}`,
          supplierId: supId,
          buyerOwnerId: ag.buyerCorpId.toString(),
          good,
          volumeMode: mode,
          volumeValue: val,
          priceOffset: ag.pricePremium ?? 0,
        });
      }
    }

    const result = applyStockRetailTurn({
      worldEpoch: input.worldEpoch,
      turn: input.turn,
      stateIds,
      sectors,
      budgets,
      wholesale,
      inputPrices,
      inputAvailability,
      suppliers,
      contracts,
      config: input.config,
      policy,
    });
    if (!result.reconciled) {
      logger.error("stockRetailTurn", "Skipped unreconciled retail preview", undefined, {
        countryId,
        turn: input.turn,
      });
      continue;
    }
    const bulkOps: AnyBulkWriteOperation<CorporateSector>[] = [];
    const macroOps: AnyBulkWriteOperation<MacroMetricsDoc>[] = [];
    // These are preview totals. Only paid checkouts can supply budget tax receipts.
    if (v2Enabled) {
      for (const summary of Object.values(result.affordabilityByState)) {
        macroOps.push({
          updateOne: {
            filter: { _id: summary.stateId },
            update: {
              $set: {
                retailAffordability: {
                  source: "preview",
                  turn: input.turn,
                  weightedPriceRatio: summary.weightedPriceRatio,
                  stockoutRate: summary.stockoutRate,
                  shortageKeptShare: summary.shortageKeptShare,
                  taxCollected: summary.taxCollected,
                  retailSpend: summary.retailSpend,
                  retailCostOfLivingIndex: summary.retailCostOfLivingIndex,
                },
              },
            },
          },
        });
      }
    }

    for (const s of countryRetail) {
      const nextState = result.stockStateBySectorId[s._id.toString()];
      if (!nextState) throw new Error("Missing store in retail preview");
      bulkOps.push({
        updateOne: {
          filter: {
            _id: s._id as ObjectId,
            "retailStockState.worldEpoch": s.retailStockState?.worldEpoch ?? { $exists: false },
            "retailStockState.turn": s.retailStockState?.turn ?? { $exists: false },
          },
          update: { $set: { retailStockState: nextState } },
        },
      });
    }
    // The budget is shared across the country. A failed write must leave every
    // store on the previous turn so the same receipt can be retried as a unit.
    const saveCountry = async (db: Db) => {
      const writes = await corporateSectorsCollection<CorporateSector>(db).bulkWrite(bulkOps, {
        ordered: false,
      });
      if (writes.matchedCount !== bulkOps.length) {
        throw new Error("Retail inventory changed during settlement");
      }
      // A retry skips stamped stores, so their affordability figures must commit with them.
      if (macroOps.length > 0) {
        const metrics = await macroMetricsCollection<MacroMetricsDoc>(db).bulkWrite(macroOps, {
          ordered: false,
        });
        if (metrics.matchedCount !== macroOps.length) {
          throw new Error("Missing regional metrics during retail settlement");
        }
      }
      return writes.modifiedCount;
    };
    updatedSectors +=
      bulkOps.length === 1 && macroOps.length === 0
        ? await saveCountry(input.db)
        : await withSessionDb(input.db, saveCountry);
    byCountry[countryId] = result;
  }
  return { byCountry, updatedSectors };
}

/**
 * Convenience bridge called from funded market settlement when retailV2Enabled is true.
 * Derives per-country household budgets from the settled store channels and clears
 * stock-holding shelves, routed bilateral contracts, and retail freight pull.
 */
export async function runStockRetailTurnFromFundedSettlement(input: {
  db: Db;
  worldEpoch: string;
  turn: number;
  config: LiveRetailSwitchConfig;
  scopeByCorp?: ReadonlyMap<string, ConglomerateScopeEffect>;
  storeSales?: StoreSales;
  tradeReceipt: ProducerTradeReceipt;
  clearingPrices: Readonly<Record<string, number>>;
  stateCountryByStateId: ReadonlyMap<string, string>;
}): Promise<StockRetailTurnRunResult> {
  if (input.config.retailV2Enabled !== true) {
    return { byCountry: {}, updatedSectors: 0 };
  }
  const deliveriesByCountry =
    input.storeSales && input.tradeReceipt.turn === input.turn
      ? traceStoreDeliveries(input.tradeReceipt, input.storeSales, input.stateCountryByStateId)
      : undefined;
  if (!deliveriesByCountry) {
    logger.error(
      "stockRetailTurn",
      "Skipped retail preview without matching paid deliveries",
      undefined,
      { turn: input.turn }
    );
    return { byCountry: {}, updatedSectors: 0 };
  }
  const budgetsByCountry: Record<string, StateBudgets> = {};
  const markup = input.storeSales?.markup ?? 0.4;
  for (const ch of input.storeSales?.channels ?? []) {
    if (!STORE_GOOD_SET.has(ch.commodity)) continue;
    const countryId = input.stateCountryByStateId.get(ch.stateId);
    if (!countryId) continue;
    const good = ch.commodity as StoreGood;
    const countryBudgets = (budgetsByCountry[countryId] ??= {});
    const stateBudgets: GoodMap<number> = (countryBudgets[ch.stateId] ??= {});
    stateBudgets[good] = (stateBudgets[good] ?? 0) + ch.storeValue * (1 + markup) + ch.directValue;
  }

  const wholesale: Record<StoreGood, number> = {
    food:
      input.clearingPrices.food && input.clearingPrices.food > 0 ? input.clearingPrices.food : 1,
    consumer_goods:
      input.clearingPrices.consumer_goods && input.clearingPrices.consumer_goods > 0
        ? input.clearingPrices.consumer_goods
        : 1,
    electronics:
      input.clearingPrices.electronics && input.clearingPrices.electronics > 0
        ? input.clearingPrices.electronics
        : 1,
  };
  const inputPrices: Partial<Record<CommodityType, number>> = {};
  for (const [k, v] of Object.entries(input.clearingPrices)) {
    if (typeof v === "number" && v > 0) inputPrices[k as CommodityType] = v;
  }

  const wholesaleByCountry: Record<string, Readonly<Record<StoreGood, number>>> = {};
  const inputPricesByCountry: Record<string, Readonly<Partial<Record<CommodityType, number>>>> = {};
  const inputAvailabilityByCountry: Record<
    string,
    Readonly<Partial<Record<CommodityType, number>>>
  > = {};
  const countryIds = Object.keys(budgetsByCountry);
  const policyBundle =
    input.config.politicalEconomyV2Enabled === true
      ? await loadRetailPolicyByCountry(input.db, countryIds)
      : null;
  for (const countryId of countryIds) {
    wholesaleByCountry[countryId] = wholesale;
    inputPricesByCountry[countryId] = inputPrices;
    inputAvailabilityByCountry[countryId] =
      policyBundle?.logisticsAvailabilityByCountry[countryId] ?? {};
  }

  return runStockRetailTurn({
    db: input.db,
    worldEpoch: input.worldEpoch,
    turn: input.turn,
    config: input.config,
    scopeByCorp: input.scopeByCorp,
    deliveriesByCountry,
    backgroundOffers: backgroundStoreOffers(input.tradeReceipt),
    budgetsByCountry,
    wholesaleByCountry,
    inputPricesByCountry,
    inputAvailabilityByCountry,
    policyByCountry: policyBundle?.policyByCountry,
  });
}
