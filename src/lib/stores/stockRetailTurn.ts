/**
 * Thin DB shell that runs the portable stock-holding retail rules during a
 * funded corporation turn when gameConfig.retailV2Enabled is true.
 * Batches all reads and writes with tight projections (zero per-row queries).
 */
import type { Db, ObjectId, AnyBulkWriteOperation } from "mongodb";
import type { CommodityType } from "@/lib/constants/commodities";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { supplyAgreementsCollection } from "@/lib/db/repositories/supplyAgreements";
import type { FederalBudget, StateBudget } from "@/lib/db/types/budget";
import type { CorporateSector } from "@/lib/db/types/corporation";
import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";
import type { SupplyAgreement } from "@/lib/db/types/supplyAgreement";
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
import { conglomerateScopeByCorp } from "./rules/stock/conglomerateScope";

const STORE_GOOD_SET: ReadonlySet<string> = new Set(STORE_GOODS);

export interface StockRetailTurnRunResult {
  byCountry: Record<string, LiveStockRetailTurnResult>;
  updatedSectors: number;
}

/**
 * Executes the stock-holding retail turn across all countries with retail sites
 * using projected batch reads and a single bulkWrite for updated shelf state.
 */
export async function runStockRetailTurn(input: {
  db: Db;
  worldEpoch: string;
  turn: number;
  config: LiveRetailSwitchConfig;
  budgetsByCountry: Readonly<Record<string, StateBudgets>>;
  wholesaleByCountry: Readonly<Record<string, Readonly<Record<StoreGood, number>>>>;
  inputPricesByCountry: Readonly<Record<string, Readonly<Partial<Record<CommodityType, number>>>>>;
  inputAvailabilityByCountry: Readonly<
    Record<string, Readonly<Partial<Record<CommodityType, number>>>>
  >;
  policyByCountry?: Readonly<Record<string, RetailPolicyInputs>>;
  fxRateByCountry?: Readonly<Record<string, number>>;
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
            countryId: 1,
            sectorType: 1,
            displayName: 1,
            outputUnitsByCommodity: 1,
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

  const retailCorpIds = [...new Set(retailDocs.map((s) => s.corporationId))];
  const corpSectorTypes = await sectorsCol
    .find(
      { corporationId: { $in: retailCorpIds }, mothballed: { $ne: true } },
      { projection: { corporationId: 1, sectorType: 1, mothballed: 1 } }
    )
    .toArray();

  const sectorsByCorp = new Map<string, { sectorType: string; mothballed?: boolean | null }[]>();
  for (const s of corpSectorTypes) {
    const cid = s.corporationId.toString();
    const list = sectorsByCorp.get(cid) ?? [];
    list.push({ sectorType: s.sectorType, mothballed: s.mothballed });
    sectorsByCorp.set(cid, list);
  }
  const scopeByCorp = conglomerateScopeByCorp(sectorsByCorp);

  const retailByCountry = new Map<string, typeof retailDocs>();
  for (const s of retailDocs) {
    const list = retailByCountry.get(s.countryId) ?? [];
    list.push(s);
    retailByCountry.set(s.countryId, list);
  }

  const producersByCountry = new Map<string, typeof producerDocs>();
  for (const p of producerDocs) {
    const list = producersByCountry.get(p.countryId) ?? [];
    list.push(p);
    producersByCountry.set(p.countryId, list);
  }

  const byCountry: Record<string, LiveStockRetailTurnResult> = {};
  const bulkOps: AnyBulkWriteOperation<CorporateSector>[] = [];
  const macroOps: AnyBulkWriteOperation<MacroMetricsDoc>[] = [];
  const fedBudgetOps: AnyBulkWriteOperation<FederalBudget>[] = [];
  const stateBudgetOps: AnyBulkWriteOperation<StateBudget>[] = [];
  const v2Enabled = input.config.politicalEconomyV2Enabled === true;

  for (const [countryId, countryRetail] of retailByCountry) {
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
    const policy = input.policyByCountry?.[countryId];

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
        ownerDistinctSectorTypes: scopeByCorp.get(corpId)?.distinctSectorTypes ?? 2,
      };
    });

    const countryProducers = producersByCountry.get(countryId) ?? [];
    const suppliers: WholesaleSupplier[] = [];
    const supplierIdsByCorpGood = new Map<string, string[]>();
    for (const p of countryProducers) {
      const outputs = p.outputUnitsByCommodity ?? {};
      for (const [commodity, units] of Object.entries(outputs)) {
        if (!STORE_GOOD_SET.has(commodity) || !(typeof units === "number" && units > 0)) continue;
        const good = commodity as StoreGood;
        const supId = `${p._id.toString()}:${good}`;
        const price = wholesale[good];
        const marginPct =
          typeof p.profitMargin === "number" && Number.isFinite(p.profitMargin)
            ? p.profitMargin
            : 35;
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
    byCountry[countryId] = result;

    if (v2Enabled) {
      const fxRaw = input.fxRateByCountry?.[countryId];
      const fxRate = typeof fxRaw === "number" && Number.isFinite(fxRaw) && fxRaw > 0 ? fxRaw : 1;
      const fedSalesRate = Math.max(0, policy?.defaultSalesTaxRate ?? 0);
      let countryFedTaxAnchor = 0;
      let countryRetailSpendAnchor = 0;
      for (const summary of Object.values(result.affordabilityByState)) {
        macroOps.push({
          updateOne: {
            filter: { _id: summary.stateId },
            update: {
              $set: {
                retailAffordability: {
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
        const stateCombinedRate = Math.max(
          fedSalesRate,
          policy?.salesTaxRateByState?.[summary.stateId] ?? fedSalesRate
        );
        const stateOnlyRate = Math.max(0, stateCombinedRate - fedSalesRate);
        const fedTaxAnchor = Math.min(summary.taxCollected, summary.retailSpend * fedSalesRate);
        const stateTaxAnchor = Math.min(
          Math.max(0, summary.taxCollected - fedTaxAnchor),
          summary.retailSpend * stateOnlyRate
        );
        countryFedTaxAnchor += fedTaxAnchor;
        countryRetailSpendAnchor += summary.retailSpend;
        if (summary.retailSpend > 0 || stateTaxAnchor > 0) {
          stateBudgetOps.push({
            updateOne: {
              filter: { _id: summary.stateId, countryId: countryId as CountryId },
              update: {
                $set: {
                  retailSalesTaxReceiptsLocal: {
                    receiptsLocal: stateTaxAnchor * fxRate,
                    coveredBaseLocal: summary.retailSpend * fxRate,
                    taxableBaseLocal: summary.retailSpend * fxRate,
                    turn: input.turn,
                  },
                },
              },
            },
          });
        }
      }
      if (countryRetailSpendAnchor > 0 || countryFedTaxAnchor > 0) {
        fedBudgetOps.push({
          updateOne: {
            filter: { _id: countryId === COUNTRY_CONFIGS.US.id ? "federal" : countryId },
            update: {
              $set: {
                retailSalesTaxReceiptsLocal: {
                  receiptsLocal: countryFedTaxAnchor * fxRate,
                  coveredBaseLocal: countryRetailSpendAnchor * fxRate,
                  taxableBaseLocal: countryRetailSpendAnchor * fxRate,
                  turn: input.turn,
                },
              },
            },
          },
        });
      }
    }

    for (const s of countryRetail) {
      const nextState = result.stockStateBySectorId[s._id.toString()];
      if (!nextState) continue;
      bulkOps.push({
        updateOne: {
          filter: { _id: s._id as ObjectId },
          update: { $set: { retailStockState: nextState } },
        },
      });
    }
  }

  if (bulkOps.length > 0) {
    await sectorsCol.bulkWrite(bulkOps, { ordered: false });
  }
  if (macroOps.length > 0) {
    await macroMetricsCollection<MacroMetricsDoc>(input.db)
      .bulkWrite(macroOps, { ordered: false })
      .catch(() => undefined);
  }
  if (fedBudgetOps.length > 0) {
    await federalBudgetCollection(input.db)
      .bulkWrite(fedBudgetOps, { ordered: false })
      .catch(() => undefined);
  }
  if (stateBudgetOps.length > 0) {
    await stateBudgetsCollection(input.db)
      .bulkWrite(stateBudgetOps, { ordered: false })
      .catch(() => undefined);
  }

  return { byCountry, updatedSectors: bulkOps.length };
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
  storeSales?: StoreSales;
  clearingPrices: Readonly<Record<string, number>>;
  stateCountryByStateId: ReadonlyMap<string, string>;
  exchangeRatesByCurrency?: ReadonlyMap<CurrencyCode, number>;
}): Promise<StockRetailTurnRunResult> {
  if (input.config.retailV2Enabled !== true) {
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
  const fxRateByCountry: Record<string, number> = {};
  for (const countryId of countryIds) {
    wholesaleByCountry[countryId] = wholesale;
    inputPricesByCountry[countryId] = inputPrices;
    inputAvailabilityByCountry[countryId] =
      policyBundle?.logisticsAvailabilityByCountry[countryId] ?? {};
    const code = COUNTRY_CONFIGS[countryId as CountryId]?.currencyCode;
    const rate = code ? input.exchangeRatesByCurrency?.get(code) : undefined;
    if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
      fxRateByCountry[countryId] = rate;
    }
  }

  return runStockRetailTurn({
    db: input.db,
    worldEpoch: input.worldEpoch,
    turn: input.turn,
    config: input.config,
    budgetsByCountry,
    wholesaleByCountry,
    inputPricesByCountry,
    inputAvailabilityByCountry,
    policyByCountry: policyBundle?.policyByCountry,
    fxRateByCountry,
  });
}
