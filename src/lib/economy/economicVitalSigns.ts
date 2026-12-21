import { decodeBondSnapshots, decodeSectorSnapshots } from "@/lib/db/sectorSnapshot";
import { loadLedgerTurnoverAndCount, type prefetchLedgerHistory } from "./ledgerTurnoverCache";
import type { Db } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { EconomicVitalSigns } from "@/lib/db/types/economicVitalSigns";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import type { IndexFund } from "@/lib/db/types/indexFund";
import type { NppMarketEntryFunnel } from "@/lib/db/types/marketFormation";
import type { LedgerReconciliation } from "@/lib/ledger/types";
import type { BalanceSnapshot } from "@/lib/ledger/types";
import type { CommoditySourcingDoc } from "@/lib/logistics/sourcingLedger";
import { createStrategyRatesLookup } from "@/lib/constants/sectorStrategies";
import { computeSectorCommodityUnits } from "@/lib/corporations/corpCommodityFlows";
import { resolveGroupRows } from "@/lib/corporations/groups/groupMembership";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import type { SovereignDemandGapFund } from "@/lib/bonds/sovereignIssueDiagnostics";
import {
  computeFundAllocationBreakdown,
  INDEX_FUND_RESERVE_CASH_BUFFER_FRACTION,
} from "@/lib/indexFunds/fundAllocation";
import { getAllFundDefinitions } from "@/lib/indexFunds/fundDefinitions";
import { corpCapitalToAnchor } from "@/lib/currency/corporationCapital";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { vitalSignsWindowStart } from "./economicVitalSignsHelpers";
import {
  type Inputs,
  type SovereignFundDemandInput,
  type VitalSignsHistoryRow,
  type CommodityParticipant,
  type RingFencedCashRow,
  computeEconomicVitalSigns,
} from "./economicVitalSignsMetrics";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { NUMERIC_BSON_TYPE } from "@/lib/db/queryHelpers";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { statesCollection } from "@/lib/db/repositories/states";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { commodityFlowsCollection } from "@/lib/db/repositories/commodityFlows";
import { moneySupplySnapshotsCollection } from "@/lib/db/repositories/moneySupplySnapshots";
import { commoditySourcingFlowsCollection } from "@/lib/db/repositories/commoditySourcingFlows";
import { stockExchangeSnapshotsCollection } from "@/lib/db/repositories/stockExchangeSnapshots";
import { shareTradeHistoryCollection } from "@/lib/db/repositories/shareTradeHistory";
import { ledgerReconciliationsCollection } from "@/lib/db/repositories/ledgerReconciliations";
import { wealthListSnapshotsCollection } from "@/lib/db/repositories/wealthListSnapshots";
import { balanceSnapshotsCollection } from "@/lib/db/repositories/balanceSnapshots";
import { economicVitalSignsCollection } from "@/lib/db/repositories/economicVitalSigns";
import { nppMarketEntryFunnelsCollection } from "@/lib/db/repositories/nppMarketEntryFunnels";
export {
  summarizeLedgerTurnover,
  computeEconomicVitalSigns,
  type SovereignFundDemandInput,
  type VitalSignsHistoryRow,
  type LedgerTurnoverRow,
  type RingFencedCashRow,
  type RingFencedCashSummary,
} from "./economicVitalSignsMetrics";

export const ECONOMIC_VITAL_SIGNS_COLLECTION = "economicVitalSigns";

type ProjectedMetric = { value: number | null } | undefined;

type HistoryProjection = {
  turn: number;
  securities?: {
    depthToMarketCap?: ProjectedMetric;
    twoSidedListingShare?: ProjectedMetric;
    activeTradedListingShare?: ProjectedMetric;
    sovereignNoHolderBondShare?: ProjectedMetric;
    corporateNoHolderBondShare?: ProjectedMetric;
  };
};

/**
 * Mirror of `resolveFundBondCountryId` (fundBondReserve): the country whose
 * paper a fund buys when restricted to home paper. Kept local so the
 * diagnostics path does not import the deploy shell.
 */
function resolveGapFundHome(fund: Pick<IndexFund, "countryId" | "anchorCurrencyCode">): string {
  if (fund.countryId) return fund.countryId;
  const byCurrency = (Object.entries(COUNTRY_CURRENCY_MAP) as [string, string][]).find(
    ([, currency]) => currency === fund.anchorCurrencyCode
  );
  if (byCurrency) return byCurrency[0]!;
  return "US";
}

/**
 * Assemble the demand-gap input from projected reads plus loaded bonds.
 * The per-fund bond principal is valued in memory, adding no per-row query.
 */
function assembleSovereignFundDemand(
  bonds: Bond[],
  funds: IndexFund[],
  ratings: { _id: string; creditRating?: string }[],
  fxRows: ExchangeRate[],
  crossBorderEnabled: boolean
): SovereignFundDemandInput {
  const rateByCurrency = new Map(fxRows.map((row) => [row.currencyCode, row.rate]));
  const tradableCurrencies = fxRows.flatMap((row) =>
    row.currencyCode && typeof row.rate === "number" && row.rate > 0 ? [row.currencyCode] : []
  );
  const controlledCurrencies = fxRows.flatMap((row) =>
    row.currencyCode && row.capitalControls === true ? [row.currencyCode] : []
  );
  const ratingByCountry = new Map<string, string | undefined>();
  for (const row of ratings) {
    ratingByCountry.set(row._id === "federal" ? "US" : row._id, row.creditRating);
  }
  const universeBySlug = new Map(
    getAllFundDefinitions().flatMap((def) =>
      def.bondUniverse ? [[def.slug, def.bondUniverse] as const] : []
    )
  );
  // A position in a currency with no live rate contributes nothing instead of
  // failing the snapshot; the issue itself then classifies as
  // `currency_mismatch`, which is the actionable reading.
  const principalByFundId = new Map<string, number>();
  for (const bond of bonds) {
    const currencyCode =
      bond.currencyCode ??
      (bond.countryId && bond.countryId in COUNTRY_CURRENCY_MAP
        ? COUNTRY_CURRENCY_MAP[bond.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
        : "USD");
    const rate = rateByCurrency.get(currencyCode) ?? 0;
    if (!(rate > 0)) continue;
    const price = Number.isFinite(bond.marketPrice) ? bond.marketPrice : 1;
    for (const holder of bond.holders ?? []) {
      const fundId = holder.fundId?.toString();
      const units =
        typeof holder.units === "number" && Number.isFinite(holder.units)
          ? Math.floor(holder.units)
          : 0;
      if (!fundId || units <= 0) continue;
      const local = units * BOND_UNIT_FACE_VALUE * price;
      principalByFundId.set(
        fundId,
        (principalByFundId.get(fundId) ?? 0) + corpCapitalToAnchor(local, currencyCode, rate)
      );
    }
  }
  const gapFunds: SovereignDemandGapFund[] = [];
  const fundIdToKey = new Map<string, string>();
  for (const fund of funds) {
    const id = fund._id.toString();
    fundIdToKey.set(id, fund.slug);
    // Same serviceability as the deploy pass (`listServiceableFunds`).
    const serviceable =
      fund.status === "active" ||
      (fund.status === "paused" && fund.pauseReason === "backing_ratio");
    const breakdown = computeFundAllocationBreakdown(
      {
        cashAnchor: fund.cashAnchor ?? 0,
        holdings: fund.holdings ?? [],
        bondAllocations: [],
        kind: fund.kind,
      },
      { bondPrincipalAnchor: principalByFundId.get(id) ?? 0 }
    );
    gapFunds.push({
      key: fund.slug,
      homeCountryId: resolveGapFundHome(fund),
      scope: fund.scope,
      kind: fund.kind,
      active: serviceable,
      deployableCashAnchor: breakdown.cashAvailableForBondDeployAnchor,
      cashAboveBufferAnchor: Math.max(
        0,
        breakdown.cashAnchor -
          Math.min(
            breakdown.cashAnchor,
            INDEX_FUND_RESERVE_CASH_BUFFER_FRACTION * breakdown.totalBackingAnchor
          )
      ),
      // Coverage funds ensured under the domestic gate carry no standing
      // definition entry; like the deploy path (`deployBondReserveFromCash`),
      // a country bond fund with a home country means its home-sovereign
      // mandate. Otherwise the classifier skips the fund and reports its
      // home issues as `no_domestic_fund`.
      bondUniverse:
        fund.kind === "bond"
          ? (universeBySlug.get(fund.slug) ??
            (fund.countryId ? ({ issuerType: "sovereign", homeOnly: true } as const) : undefined))
          : undefined,
    });
  }
  return {
    funds: gapFunds,
    fundIdToKey,
    tradableCurrencies,
    controlledCurrencies,
    ratingByCountry,
    crossBorderEnabled,
  };
}

export async function snapshotEconomicVitalSigns(
  db: Db,
  turn: number,
  ledgerHistory?: ReturnType<typeof prefetchLedgerHistory>
): Promise<EconomicVitalSigns> {
  const windowStart = vitalSignsWindowStart(turn);
  const shareOrdersPromise = Promise.all([
    shareOrdersCollection(db)
      .find(
        { status: "open" },
        {
          batchSize: 2_000,
          projection: {
            _id: 0,
            status: 1,
            corporationId: 1,
            sharesRemaining: 1,
            type: 1,
            pricePerShare: 1,
            liquidityProvider: 1,
          },
        }
      )
      .toArray(),
    shareOrdersCollection(db)
      .find(
        { status: "filled" },
        { batchSize: 5_000, projection: { _id: 0, status: 1, createdAt: 1, updatedAt: 1 } }
      )
      .sort({ updatedAt: -1 })
      .limit(5_000)
      .toArray(),
  ]).then(([open, filled]) => [...open, ...filled]);
  const [
    currentFlows,
    flowHistory,
    prices,
    sourcing,
    sectors,
    globalExchange,
    firmIncome,
    trades,
    shareOrders,
    bonds,
    globalWealth,
    money,
    reconciliation,
    balanceSnapshot,
    ledgerWindow,
    exchangeRates,
    corporations,
    states,
    entryFunnel,
    historyDocs,
    demandFunds,
    demandRatings,
    demandLiquidity,
    inputReliefWorld,
  ] = await Promise.all([
    commodityFlowsCollection(db)
      .find(
        { turn },
        {
          projection: {
            _id: 0,
            commodity: 1,
            supplyUnits: 1,
            demandUnitsLedger: 1,
            demandUnits: 1,
            clearedUnitsPooled: 1,
            clearedUnits: 1,
            price: 1,
            byCountry: 1,
          },
        }
      )
      .toArray(),
    commodityFlowsCollection(db)
      // Historical fill-rate medians only need these pooled totals. In
      // particular, do not decode each turn's large `byCountry` diagnostic
      // object for the entire 48-turn window.
      .find(
        { turn: { $gte: windowStart, $lte: turn } },
        {
          batchSize: 2_000,
          projection: {
            _id: 0,
            turn: 1,
            demandUnitsLedger: 1,
            demandUnits: 1,
            clearedUnitsPooled: 1,
            clearedUnits: 1,
          },
        }
      )
      .toArray(),
    commodityPricesCollection(db)
      .find(
        {},
        {
          projection: {
            commodity: 1,
            basePrice: 1,
            stateDemand: 1,
            stateSupply: 1,
            stateDeliveredSupply: 1,
            statePlacedSupply: 1,
            globalDemand: 1,
            globalSupply: 1,
            demandTruncatedUnits: 1,
            latentShortageMultiple: 1,
          },
        }
      )
      .toArray(),
    commoditySourcingFlowsCollection<CommoditySourcingDoc>(db)
      .find(
        { turn },
        {
          projection: {
            demandUnitsIntent: 1,
            intraStateUnits: 1,
            interStateUnits: 1,
            importUnits: 1,
            unmetUnits: 1,
            toleranceBoundUnits: 1,
            capacityBoundUnits: 1,
            shortageResponsiveUnits: 1,
          },
        }
      )
      .toArray(),
    corporateSectorsCollection(db)
      .find<Buffer>(
        {},
        {
          raw: true,
          batchSize: 25_000,
          projection: {
            _id: 0,
            corporationId: 1,
            countryId: 1,
            stateId: 1,
            sectorType: 1,
            revenue: 1,
            strategyId: 1,
            transitionFromStrategyId: 1,
            transitionStartTurn: 1,
            capitalStock: 1,
            operatingCapacityUnits: 1,
            producedUnits: 1,
            mothballed: 1,
            productionPolicyLevel: 1,
            embargoSuspended: 1,
            embargoExportExposure: 1,
            militaryDivertedFraction: 1,
            militaryDivertedTurn: 1,
            throughputFactor: 1,
            soldUnits: 1,
            workersDesired: 1,
            workers: 1,
            lowFillTurns: 1,
            soldByCommodityTurn: 1,
            "producerSettlement.turn": 1,
            "producerSettlement.products.offeredUnits": 1,
            "producerSettlement.products.soldUnits": 1,
            "producerSettlement.products.internalDeliveredUnits": 1,
            stockpileUnsold: 1,
          },
        }
      )
      .toArray()
      .then(decodeSectorSnapshots),
    stockExchangeSnapshotsCollection(db).findOne(
      { _id: "global" },
      {
        projection: {
          "listings._id": 1,
          "listings.totalShares": 1,
          "listings.publicFloat": 1,
          "listings.marketCapAnchor": 1,
          "listings.marketCap": 1,
          "listings.totalRevenueAnchor": 1,
          "listings.totalRevenue": 1,
          "listings.incomeAnchor": 1,
          "listings.income": 1,
          "listings.sharePriceAnchor": 1,
          "listings.sharePrice": 1,
          "listings.priceChange48h": 1,
        },
      }
    ),
    corporationHistoryCollection<{ corporationId: { toString(): string }; income: number }>(db)
      .find({ turn }, { batchSize: 3_000, projection: { _id: 0, corporationId: 1, income: 1 } })
      .toArray(),
    shareTradeHistoryCollection(db)
      .find(
        { turn: { $gte: windowStart, $lte: turn } },
        {
          batchSize: 15_000,
          projection: { _id: 0, kind: 1, corporationId: 1, totalAnchor: 1, from: 1, to: 1 },
        }
      )
      .toArray(),
    shareOrdersPromise,
    bondsCollection(db)
      .find<Buffer>(
        { matured: false },
        {
          raw: true,
          batchSize: 10_000,
          projection: {
            _id: 0,
            matured: 1,
            issuerType: 1,
            totalIssued: 1,
            maturityTurn: 1,
            countryId: 1,
            currencyCode: 1,
            marketPrice: 1,
            publicFloat: 1,
            "holders.fundId": 1,
            "holders.units": 1,
          },
        }
      )
      .toArray()
      .then(decodeBondSnapshots),
    wealthListSnapshotsCollection(db).findOne(
      { _id: "global" },
      { projection: { "entries.totalWealth": 1 } }
    ),
    moneySupplySnapshotsCollection(db)
      .find(
        { turn },
        {
          projection: {
            countryId: 1,
            currencyCode: 1,
            accountingVersion: 1,
            annualizedM2GrowthPct: 1,
            m1: 1,
            m2: 1,
            externalBroadMoney: 1,
            bankDeposits: 1,
            creditOutstanding: 1,
            excludedBondPoolCash: 1,
          },
        }
      )
      .toArray(),
    ledgerReconciliationsCollection<LedgerReconciliation>(db).findOne(
      { turn },
      {
        projection: {
          _id: 0,
          status: 1,
          "trialBalance.unbalancedCount": 1,
          "stockVsFlow.divergentCount": 1,
          "stockVsFlow.skipped": 1,
          "stockVsFlow.byKind": 1,
          "moneySupply.findings": 1,
        },
      }
    ),
    balanceSnapshotsCollection<BalanceSnapshot>(db).findOne(
      { turn },
      { projection: { balances: 1 } }
    ),
    loadLedgerTurnoverAndCount(db, windowStart, turn, ledgerHistory),
    exchangeRatesCollection(db)
      .find({}, { projection: { currencyCode: 1, rate: 1, capitalControls: 1 } })
      .toArray(),
    // Only formalized subsidiaries add ownership edges. Standalone firms
    // without ring-fenced cash use their own id as the ownership root.
    corporationsCollection(db)
      .find(
        {
          $or: [
            { subsidiaryFormalizedAtTurn: { $type: NUMERIC_BSON_TYPE } },
            { "bankCharter.status": "active" },
            { shareEscrowBalance: { $type: NUMERIC_BSON_TYPE } },
          ],
        },
        {
          projection: {
            "shareholders.corporationId": 1,
            "shareholders.shares": 1,
            "shareholders.superShares": 1,
            totalShares: 1,
            superShareMultiplier: 1,
            subsidiaryFormalizedAtTurn: 1,
            "bankCharter.status": 1,
            "bankCharter.currency": 1,
            "bankCharter.cashReserves": 1,
            liquidCurrencyCode: 1,
            shareEscrowBalance: 1,
          },
        }
      )
      .toArray(),
    statesCollection(db)
      .find({}, { projection: { _id: 1, countryId: 1 } })
      .toArray(),
    nppMarketEntryFunnelsCollection<NppMarketEntryFunnel>(db).findOne(
      { _id: `turn:${turn}` },
      {
        projection: {
          _id: 0,
          corporationsObserved: 1,
          entered: 1,
          rejected: 1,
          reasonCounts: 1,
          "diagnostics.targetStateId": 1,
          "diagnostics.targetSectorType": 1,
          "diagnostics.reason": 1,
        },
      }
    ),
    // Narrow projection on purpose: the full snapshot carries per-cell arrays.
    economicVitalSignsCollection<EconomicVitalSigns>(db)
      .find({ turn: { $gte: windowStart, $lt: turn } })
      .project<HistoryProjection>({
        turn: 1,
        "securities.depthToMarketCap.value": 1,
        "securities.twoSidedListingShare.value": 1,
        "securities.activeTradedListingShare.value": 1,
        "securities.sovereignNoHolderBondShare.value": 1,
        "securities.corporateNoHolderBondShare.value": 1,
      })
      .sort({ turn: 1 })
      .toArray(),
    // Equity backing needs the latest holding values and the cost fallback.
    indexFundsCollection(db)
      .find(
        {},
        {
          projection: {
            slug: 1,
            countryId: 1,
            scope: 1,
            kind: 1,
            status: 1,
            pauseReason: 1,
            anchorCurrencyCode: 1,
            cashAnchor: 1,
            "holdings.shares": 1,
            "holdings.avgCostPerShareAnchor": 1,
            "holdings.lastValueAnchor": 1,
          },
        }
      )
      .toArray(),
    federalBudgetCollection<{
      _id: string;
      creditRating?: string;
      priceIndex?: number;
      economicFactors?: { inflationRate?: number };
    }>(db)
      .find(
        {},
        { projection: { creditRating: 1, priceIndex: 1, "economicFactors.inflationRate": 1 } }
      )
      .toArray(),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { indexFundBondLiquidityEnabled: 1 } }
    ),
    gameStateCollection<{ _id: string; preset?: string; hardwareInputReliefStartTurn?: number }>(
      db
    ).findOne({ _id: "current" }, { projection: { preset: 1, hardwareInputReliefStartTurn: 1 } }),
  ]);
  const eraUnitScale = getEraUnitScale(resolvePresetIdFromGameState(inputReliefWorld));
  const fxByCurrency = new Map(exchangeRates.map((row) => [row.currencyCode, row.rate]));
  if (!fxByCurrency.has("USD")) fxByCurrency.set("USD", 1);
  const groupMembership = resolveGroupRows(corporations);
  const ringFenced: RingFencedCashRow[] = corporations
    .filter(
      (corp) => corp.bankCharter?.status === "active" || typeof corp.shareEscrowBalance === "number"
    )
    .map((corp) => ({
      charterActive: corp.bankCharter?.status === "active",
      charterCurrency: corp.bankCharter?.currency ?? "USD",
      cashReserves: corp.bankCharter?.cashReserves,
      // Absent on pre-forex corps: home currency, same fallback the
      // corporation type documents for liquidCapital.
      liquidCurrency: corp.liquidCurrencyCode ?? "USD",
      escrowBalance: corp.shareEscrowBalance,
    }));
  const commodityParticipants: CommodityParticipant[] = [];
  const flowContext = {
    plantsEnabled: true,
    eraUnitScale,
    preset: inputReliefWorld?.preset,
    hardwareInputReliefStartTurn: inputReliefWorld?.hardwareInputReliefStartTurn,
  };
  const ratesFor = createStrategyRatesLookup(
    turn,
    flowContext.preset,
    flowContext.hardwareInputReliefStartTurn
  );
  for (const sector of sectors) {
    const corporationId = sector.corporationId.toString();
    const ownershipRootId = groupMembership.rootByCorpId.get(corporationId) ?? corporationId;
    const currencyCode = COUNTRY_CURRENCY_MAP[sector.countryId];
    const fxRate = fxByCurrency.get(currencyCode) ?? 1;
    const { supply, demand } = computeSectorCommodityUnits(sector, turn, flowContext, {
      strategyRates: sector.mothballed === true ? undefined : ratesFor(sector),
      revenueAnchor: fxRate > 0 ? sector.revenue / fxRate : sector.revenue,
      capacityUnits: sector.operatingCapacityUnits ?? sector.capitalStock,
    });
    // Preserve supply insertion order followed by demand-only commodities.
    for (const [commodity, sellerUnits] of supply) {
      commodityParticipants.push({
        commodity,
        corporationId,
        ownershipRootId,
        sellerUnits,
        buyerUnits: demand.get(commodity) ?? 0,
      });
    }
    for (const [commodity, buyerUnits] of demand) {
      if (supply.has(commodity)) continue;
      commodityParticipants.push({
        commodity,
        corporationId,
        ownershipRootId,
        sellerUnits: 0,
        buyerUnits,
      });
    }
  }
  const history: VitalSignsHistoryRow[] = historyDocs.map((doc) => ({
    turn: doc.turn,
    depthToMarketCap: doc.securities?.depthToMarketCap?.value ?? null,
    twoSidedListingShare: doc.securities?.twoSidedListingShare?.value ?? null,
    activeTradedListingShare: doc.securities?.activeTradedListingShare?.value ?? null,
    sovereignNoHolderBondShare: doc.securities?.sovereignNoHolderBondShare?.value ?? null,
    corporateNoHolderBondShare: doc.securities?.corporateNoHolderBondShare?.value ?? null,
  }));
  const sovereignDemand = assembleSovereignFundDemand(
    bonds,
    demandFunds,
    demandRatings,
    exchangeRates,
    demandLiquidity?.indexFundBondLiquidityEnabled === true
  );
  const health = nationalInflationByCountry(demandRatings);
  const priceIndices = demandRatings
    .map((b) => b.priceIndex)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  const worldPriceIndex =
    priceIndices.length > 0 ? priceIndices[Math.floor(priceIndices.length / 2)] : null;
  const { ledgerTurnover, ledgerEntryCount } = ledgerWindow;
  const snapshot = computeEconomicVitalSigns({
    turn,
    now: new Date(),
    history,
    currentFlows,
    flowHistory,
    prices,
    sourcing,
    sectors,
    globalExchange,
    worldPriceIndex,
    firmIncome: firmIncome.map((row) => ({
      corporationId: row.corporationId.toString(),
      income: row.income,
    })),
    trades,
    shareOrders,
    bonds,
    globalWealth,
    money,
    health,
    reconciliation,
    balanceSnapshot,
    ledgerTurnover,
    ledgerEntryCount,
    ringFenced,
    anchorRates: Object.fromEntries(fxByCurrency),
    commodityParticipants,
    states,
    entryFunnel,
    eraUnitScale,
    sovereignDemand,
  });
  await economicVitalSignsCollection<EconomicVitalSigns>(db).replaceOne(
    { _id: snapshot._id },
    snapshot,
    { upsert: true }
  );
  return snapshot;
}

/**
 * Per-country inflation from the national budgets, the same source and default
 * the health snapshot's economy block uses: the US budget is the legacy
 * `federal` document and every other national budget is keyed by country code.
 */
export function nationalInflationByCountry(
  budgets: ReadonlyArray<{ _id: string; economicFactors?: { inflationRate?: number } }>
): NonNullable<Inputs["health"]> {
  const byCountry: Partial<Record<string, { inflation: number }>> = {};
  for (const budget of budgets) {
    const countryId = budget._id === "federal" ? "US" : budget._id;
    byCountry[countryId] = { inflation: budget.economicFactors?.inflationRate ?? 0 };
  }
  return { economy: { byCountry } };
}
