import type { UpdateOneModel } from "mongodb";
import { ObjectId, type Db } from "mongodb";
import { boundedParallelMap } from "@/lib/indexFunds/boundedParallelMap";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { Corporation } from "@/lib/db/types";
import type { Bond } from "@/lib/db/types/bond";
import type { BankCharter, BankTreasuryTradeReceipt } from "@/lib/db/types/bank";
import type { BankingPolicySnapshot } from "@/lib/banking/rules/policy";
import { savingsReadsAuthoritative } from "@/lib/banking/rules/policy";
import { bankEquity } from "@/lib/banking/rules/balanceSheet";
import {
  planBankTreasurySweep,
  allocateBankTreasuryHolderLots,
  bankTreasuryAllocatedCostBasis,
  quoteBankTreasuryBond,
  type BankTreasurySweepCandidate,
} from "@/lib/banking/rules/bankTreasury";
import {
  bondPoolCurrency,
  type BondPoolQuoteSnapshot,
  loadBondPoolsByCurrency,
  type LoadedBondQuote,
  loadBondQuote,
} from "@/lib/bonds/marketPool";
import { resumeSettlement } from "@/lib/banking/settlementJournal";
import { quoteSovereignPrimaryBankPurchase } from "./rules/sovereignPrimary";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import {
  loadPrimaryAccounting,
  primaryFinancingRate,
} from "@/lib/bonds/sovereignPrimarySettlement";
import {
  type BankState,
  type BankTreasuryPosition,
  type BankTreasuryOverview,
  type BankTreasuryTradeResult,
  roundLocal,
  holderLotInputs,
  freezeHolderSnapshot,
  activeHolderUnits,
  poolSnapshot,
  bankCashFloor,
  loadCashFloorContext,
  type CashFloorContext,
} from "./bankTreasuryShared";
export {
  BANK_TREASURY_TRADES_COLLECTION,
  type BankTreasuryPosition,
  type BankTreasuryOverview,
  type BankTreasuryTradeResult,
} from "./bankTreasuryShared";
import { markBankTreasury, runReceipt } from "./bankTreasuryReceipt";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { loadLockedSovereignBudgets } from "@/lib/sovereignDefault/marketAccessRead";
import { isSovereignMarketLocked } from "@/lib/sovereignDefault/rules/marketAccess";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bankTreasuryTradesCollection } from "@/lib/db/repositories/bankTreasuryTrades";

type TreasuryReadSnapshot = {
  bonds?: Bond[];
  pools?: Awaited<ReturnType<typeof loadBondPoolsByCurrency>>;
  bank?: Pick<BankState, "_id" | "bankCharter">;
  cashFloor?: Awaited<ReturnType<typeof bankCashFloor>>;
  cashFloorContext?: CashFloorContext;
  includePrimaryOffers?: boolean;
  sweepPools?: Map<CurrencyCode, BondPoolQuoteSnapshot>;
  deferMark?: (bank: BankCharter, mark: number) => void;
};
type SweepQuoteSnapshot = {
  pools: Map<CurrencyCode, BondPoolQuoteSnapshot>;
  cashFloorContext?: CashFloorContext;
};

/** Load only same-currency sovereign bills and pool cash while the feature is enabled. */
export async function getBankTreasuryOverview(
  db: Db,
  bankId: ObjectId,
  policy: BankingPolicySnapshot,
  turn: number,
  preloaded?: TreasuryReadSnapshot
): Promise<BankTreasuryOverview | null> {
  if (!policy.bankTreasury) return null;
  const bank =
    preloaded?.bank ??
    (await corporationsCollection<BankState>(db).findOne(
      { _id: bankId, "bankCharter.status": "active" },
      { projection: { bankCharter: 1, name: 1 } }
    ));
  const charter = bank?.bankCharter;
  if (!charter || charter.status !== "active") return null;
  const includePrimaryOffers = policy.sovereignPrimary && preloaded?.includePrimaryOffers !== false;
  const currency = charter.currency;
  const bonds =
    preloaded?.bonds ??
    (await bondsCollection(db)
      .find({
        issuerType: "sovereign",
        matured: { $ne: true },
        defaulted: { $ne: true },
        $and: [
          { $or: [{ currencyCode: currency }, { currencyCode: { $exists: false } }] },
          {
            $or: [
              { publicFloat: { $gt: 0 } },
              ...(includePrimaryOffers ? [{ unsoldUnits: { $gt: 0 } }] : []),
              { holders: { $elemMatch: { bankId, charteredTurn: charter.charteredTurn } } },
            ],
          },
        ],
      })
      .toArray());
  const [pools, lockedIssuers] = await Promise.all([
    preloaded?.pools ?? loadBondPoolsByCurrency(db),
    loadLockedSovereignBudgets(
      db,
      includePrimaryOffers
        ? bonds.flatMap((bond) =>
            bond.countryId && (bond.unsoldUnits ?? 0) > 0
              ? [getNationalBudgetId(bond.countryId)]
              : []
          )
        : [],
      turn
    ),
  ]);
  const primaryAvailable = (bond: Bond) =>
    includePrimaryOffers &&
    bond.countryId != null &&
    !lockedIssuers.has(getNationalBudgetId(bond.countryId)) &&
    (bond.unsoldUnits ?? 0) > 0;
  const cashFloor =
    preloaded?.cashFloor ??
    (await bankCashFloor(
      db,
      charter,
      savingsReadsAuthoritative(policy, currency),
      bankId,
      preloaded?.cashFloorContext
    ));
  const cashReserves = Math.max(0, charter.cashReserves ?? 0);
  const positions: BankTreasuryPosition[] = [];
  const primaryOffers: NonNullable<BankTreasuryOverview["primaryOffers"]> = [];
  const eligibleBonds = bonds.filter((bond) => {
    if (bondPoolCurrency(bond) !== currency) return false;
    const units = activeHolderUnits(bond.holders ?? [], bankId, charter.charteredTurn);
    return (bond.publicFloat ?? 0) > 0 || primaryAvailable(bond) || units > 0;
  });
  const pool = poolSnapshot(pools.get(currency));
  const quotes: LoadedBondQuote[] = await Promise.all(
    eligibleBonds.map((bond) => loadBondQuote(db, bond, { pools: new Map([[currency, pool]]) }))
  );
  for (const [index, bond] of eligibleBonds.entries()) {
    const units = activeHolderUnits(bond.holders ?? [], bankId, charter.charteredTurn);
    const quote = quotes[index]!;
    const pure = quoteBankTreasuryBond({
      bond,
      currency,
      currentTurn: turn,
      poolCashLocal: quote.poolCashLocal,
      poolTargetCashLocal: quote.targetCashLocal,
      appetite: quote.appetite,
    });
    const position: BankTreasuryPosition = {
      bondId: bond._id.toHexString(),
      issuer: bond.issuerName ?? bond.countryId ?? "Sovereign",
      countryId: String(bond.countryId ?? ""),
      currency,
      units,
      maturityTurn: bond.maturityTurn,
      remainingTurns: pure.remainingTurns,
      couponRate: bond.couponRate,
      bidPerUnitLocal: quote.bidPerUnit,
      askPerUnitLocal: quote.askPerUnit,
      annualizedContractYieldPercent: pure.annualizedContractYieldPercent,
      executablePoolDepthUnits: quote.depthUnitsAtBid,
      publicFloatUnits: pure.publicFloatUnits,
      markedValueLocal: roundLocal(units * quote.bidPerUnit, currency),
      eligibleToBuy: pure.eligible,
    };
    if ((bond.publicFloat ?? 0) > 0 || units > 0) positions.push(position);
    if (
      primaryAvailable(bond) &&
      ["investment", "universal"].includes(charter.type) &&
      bond.maturityTurn > turn &&
      bond.currencyCode === currency &&
      !bond.sovereignMaturityClaim
    )
      primaryOffers.push({ ...position, unsoldUnits: bond.unsoldUnits! });
  }
  positions.sort((a, b) => a.remainingTurns - b.remainingTurns || a.bondId.localeCompare(b.bondId));
  return {
    currency,
    cashReserves,
    cashFloor,
    spendableCash: Math.max(0, cashReserves - cashFloor.floorLocal),
    markValueLocal: roundLocal(
      positions.reduce((sum, row) => sum + row.markedValueLocal, 0),
      currency
    ),
    autoSweep: charter.sovereignTreasuryAutoSweep === true,
    fundingRatePercent: cashFloor.fundingRatePercent,
    positions,
    ...(includePrimaryOffers ? { primaryOffers } : {}),
  };
}

async function loadQuoteForTrade(
  db: Db,
  bond: Bond,
  currency: CurrencyCode,
  turn: number,
  preloaded?: ReadonlyMap<CurrencyCode, BondPoolQuoteSnapshot>
): Promise<{
  quote: LoadedBondQuote;
  eligible: boolean;
  annualizedContractYieldPercent: number;
}> {
  const pools = preloaded ?? (await loadBondPoolsByCurrency(db));
  const snapshot = poolSnapshot(pools.get(currency));
  const quote = await loadBondQuote(db, bond, { pools: new Map([[currency, snapshot]]) });
  const pure = quoteBankTreasuryBond({
    bond,
    currency,
    currentTurn: turn,
    poolCashLocal: quote.poolCashLocal,
    poolTargetCashLocal: quote.targetCashLocal,
    appetite: quote.appetite,
  });
  return {
    quote,
    eligible: pure.eligible,
    annualizedContractYieldPercent: pure.annualizedContractYieldPercent,
  };
}

function terminalTradeResult(receipt: BankTreasuryTradeReceipt): BankTreasuryTradeResult | null {
  if (receipt.status === "open") return null;
  if (receipt.status === "completed") {
    return {
      status: "completed",
      tradeId: receipt._id,
      side: receipt.side,
      units: receipt.units,
      amountLocal: receipt.amountLocal,
    };
  }
  return {
    status: "rejected",
    tradeId: receipt._id,
    side: receipt.side,
    units: receipt.units,
    amountLocal: receipt.amountLocal,
    error: receipt.error ?? "The frozen treasury trade was rejected",
  };
}

/** Execute one frozen manual or automatic trade through durable inventory and cash receipts. */
export async function tradeBankTreasuryBill(
  db: Db,
  input: {
    bankId: ObjectId;
    bondId: ObjectId;
    side: "buy" | "sell";
    units: number;
    turn: number;
    policy: BankingPolicySnapshot;
    tradeId?: string;
    allowFailedEstate?: boolean;
    primary?: boolean;
    maxCostLocal?: number;
    automaticSweep?: boolean;
    skipMark?: boolean;
  },
  sweep?: SweepQuoteSnapshot
): Promise<BankTreasuryTradeResult> {
  if (!input.policy.bankTreasury || (input.primary && !input.policy.sovereignPrimary))
    return {
      status: "rejected",
      tradeId: input.tradeId ?? "disabled",
      side: input.side,
      units: 0,
      amountLocal: 0,
      error: "Bank treasury bills are disabled",
    };
  const units = Math.floor(input.units);
  if (!Number.isSafeInteger(units) || units <= 0)
    return {
      status: "rejected",
      tradeId: input.tradeId ?? "invalid",
      side: input.side,
      units: 0,
      amountLocal: 0,
      error: "Units must be a positive whole number",
    };
  const tradeId = input.tradeId ?? new ObjectId().toHexString();
  const prior = await bankTreasuryTradesCollection<BankTreasuryTradeReceipt>(db).findOne({
    _id: tradeId,
  });
  if (prior) {
    if (
      prior.bankId.toString() !== input.bankId.toString() ||
      prior.bondId.toString() !== input.bondId.toString() ||
      prior.side !== input.side ||
      prior.requestedUnits !== units ||
      Boolean(prior.primary) !== Boolean(input.primary) ||
      (prior.primary && prior.primary.maxCostLocal !== input.maxCostLocal)
    )
      throw new Error("Treasury trade key is already bound to a different frozen intent");
    const terminal = terminalTradeResult(prior);
    if (terminal && prior.primary && prior.status === "completed") {
      const finished = await resumeSettlement(db, `bank-treasury:${prior._id}:cash`);
      if (finished.error || !["applied", "replayed"].includes(finished.status))
        return { ...terminal, status: "pending", error: finished.error };
    }
    if (terminal) return terminal;
    try {
      return await runReceipt(db, prior, input.policy, input.skipMark, sweep?.cashFloorContext);
    } finally {
      if (sweep) sweep.pools.clear();
    }
  }
  const [bank, bond] = await Promise.all([
    corporationsCollection<BankState>(db).findOne(
      { _id: input.bankId },
      { projection: { bankCharter: 1 } }
    ),
    bondsCollection(db).findOne({ _id: input.bondId }),
  ]);
  const charter = bank?.bankCharter;
  const exactFailedEstate =
    input.allowFailedEstate === true &&
    input.side === "sell" &&
    charter?.status === "failed" &&
    charter.depositorsResolvedTurn == null;
  if (!charter || !bond || (charter.status !== "active" && !exactFailedEstate))
    return {
      status: "rejected",
      tradeId: input.tradeId ?? "missing",
      side: input.side,
      units,
      amountLocal: 0,
      error: "Active bank or open failed estate and sovereign bill are required",
    };
  if (input.automaticSweep && charter.sovereignTreasuryAutoSweep !== true)
    return {
      status: "rejected",
      tradeId: input.tradeId ?? "automatic-sweep-disabled",
      side: input.side,
      units: 0,
      amountLocal: 0,
      error: "Automatic bill buying is no longer enabled for this bank",
    };
  if (
    bond.issuerType !== "sovereign" ||
    bond.defaulted ||
    bond.matured ||
    bondPoolCurrency(bond) !== charter.currency
  ) {
    return {
      status: "rejected",
      tradeId: input.tradeId ?? "ineligible",
      side: input.side,
      units,
      amountLocal: 0,
      error: "Only live same-currency sovereign bills are eligible",
    };
  }
  const quoteState = await loadQuoteForTrade(
    db,
    bond,
    charter.currency,
    input.turn,
    sweep?.pools.size ? sweep.pools : undefined
  );
  if (input.side === "buy" && !input.primary && !quoteState.eligible)
    return {
      status: "rejected",
      tradeId: input.tradeId ?? "ineligible",
      side: input.side,
      units,
      amountLocal: 0,
      error: "Bill is outside the 48-turn maturity window or has no float",
    };
  const pricePerUnitLocal =
    input.side === "buy" ? quoteState.quote.askPerUnit : quoteState.quote.bidPerUnit;
  if (!(pricePerUnitLocal > 0))
    return {
      status: "rejected",
      tradeId: input.tradeId ?? "no-quote",
      side: input.side,
      units,
      amountLocal: 0,
      error: "No executable market quote is available",
    };
  let fillUnits = units;
  if (input.side === "buy") {
    const floor = await bankCashFloor(
      db,
      charter,
      savingsReadsAuthoritative(input.policy, charter.currency),
      input.bankId,
      sweep?.cashFloorContext
    );
    if (
      input.automaticSweep &&
      (!Number.isFinite(quoteState.annualizedContractYieldPercent) ||
        !Number.isFinite(floor.fundingRatePercent) ||
        quoteState.annualizedContractYieldPercent <= floor.fundingRatePercent)
    )
      return {
        status: "rejected",
        tradeId: input.tradeId ?? "negative-carry",
        side: input.side,
        units: 0,
        amountLocal: 0,
        error: "The current bill quote does not cover the bank's funded liability rate",
      };
    const available = Math.max(0, (charter.cashReserves ?? 0) - floor.floorLocal);
    fillUnits = Math.min(
      fillUnits,
      input.primary ? (bond.unsoldUnits ?? 0) : (bond.publicFloat ?? 0),
      Math.floor(available / pricePerUnitLocal)
    );
  } else {
    const availableLots = activeHolderUnits(
      bond.holders ?? [],
      input.bankId,
      charter.charteredTurn
    );
    fillUnits = Math.min(fillUnits, availableLots, quoteState.quote.depthUnitsAtBid);
  }
  if (fillUnits <= 0)
    return {
      status: "rejected",
      tradeId: input.tradeId ?? "no-depth",
      side: input.side,
      units: 0,
      amountLocal: 0,
      error:
        input.side === "buy"
          ? "No cash is available above the bank treasury floor"
          : "The pool cannot fund a sale of this size",
    };
  let amountLocal = roundLocal(fillUnits * pricePerUnitLocal, charter.currency);
  const allocations =
    input.side === "sell"
      ? allocateBankTreasuryHolderLots(
          holderLotInputs(bond.holders ?? []),
          input.bankId.toHexString(),
          charter.charteredTurn,
          fillUnits
        )
      : undefined;
  if (
    input.side === "sell" &&
    allocations?.reduce((sum, allocation) => sum + allocation.units, 0) !== fillUnits
  ) {
    return {
      status: "rejected",
      tradeId,
      side: input.side,
      units: 0,
      amountLocal: 0,
      error: "Held lots changed before sale reservation",
    };
  }
  const costBasisLocal =
    input.side === "sell" && allocations
      ? bankTreasuryAllocatedCostBasis(
          holderLotInputs(bond.holders ?? []),
          allocations,
          charter.currency
        )
      : null;
  let primary: BankTreasuryTradeReceipt["primary"];
  if (input.primary) {
    if (input.side !== "buy") throw new Error("Primary offers can only be subscribed");
    const floor = await bankCashFloor(
      db,
      charter,
      savingsReadsAuthoritative(input.policy, charter.currency),
      input.bankId,
      sweep?.cashFloorContext
    );
    const planned = quoteSovereignPrimaryBankPurchase({
      charter,
      bond,
      turn: input.turn,
      requestedUnits: units,
      askPerUnit: pricePerUnitLocal,
      bidPerUnit: quoteState.quote.bidPerUnit,
      maxCostLocal: input.maxCostLocal ?? 0,
      floorLocal: floor.floorLocal,
      playerDepositsAreLiabilities: savingsReadsAuthoritative(input.policy, charter.currency),
    });
    if (!planned.ok)
      return {
        status: "rejected",
        tradeId,
        side: input.side,
        units: 0,
        amountLocal: 0,
        error: planned.error,
      };
    fillUnits = planned.units;
    amountLocal = roundLocal(planned.cost, charter.currency);
    const budgetId = getNationalBudgetId(bond.countryId!);
    const budget = await federalBudgetCollection(db).findOne(
      { _id: budgetId },
      { projection: { currencyCode: 1, marketAccessLockedUntilTurn: 1 } }
    );
    if (!budget || budget.currencyCode !== charter.currency)
      return {
        status: "rejected",
        tradeId,
        side: input.side,
        units: 0,
        amountLocal: 0,
        error: "The issuer has no matching funded Treasury cash account",
      };
    if (isSovereignMarketLocked(budget.marketAccessLockedUntilTurn, input.turn))
      return {
        status: "rejected",
        tradeId,
        side: input.side,
        units: 0,
        amountLocal: 0,
        error: "The issuer's primary market is locked during sovereign recovery",
      };
    const accounting = await loadPrimaryAccounting(db);
    const localPerAnchor = primaryFinancingRate(accounting, bond.countryId!, charter.currency);
    if (!localPerAnchor || !Number.isFinite(localPerAnchor) || localPerAnchor <= 0)
      throw new Error("Missing sovereign primary cash valuation");
    primary = {
      countryId: bond.countryId!,
      budgetId,
      annualCoupon: planned.annualCoupon,
      markPerUnitLocal: quoteState.quote.bidPerUnit,
      maxCostLocal: input.maxCostLocal!,
      localPerAnchor,
      ledgerShadow: accounting.ledgerShadow,
      ledgerTurn: accounting.ledgerTurn ?? input.turn,
      cashReservesAtQuote: charter.cashReserves!,
      balanceGuard: Object.fromEntries(
        [
          "npcDeposits",
          "playerDeposits",
          "totalDeposits",
          "totalLoans",
          "propBookMarkValue",
          "sovereignTreasuryMarkValue",
          "discountWindowDebt",
          "discountWindowArrears",
          "cbMarginDebt",
          "cbMarginArrears",
          "interbankDebt",
          "capitalStanding",
          "depositOffset",
        ].map((field) => {
          const value = charter[field as keyof BankCharter];
          return [`bankCharter.${field}`, value === undefined ? { $exists: false } : value];
        })
      ),
    };
  }
  const now = new Date();
  const receipt: BankTreasuryTradeReceipt = {
    _id: tradeId,
    bankId: input.bankId,
    charteredTurn: charter.charteredTurn,
    bondId: input.bondId,
    currency: charter.currency,
    side: input.side,
    requestedUnits: units,
    units: fillUnits,
    ...(primary ? { primary } : {}),
    ...(allocations ? { allocations } : {}),
    ...(costBasisLocal !== null ? { costBasisLocal } : {}),
    ...(allocations ? { holderSnapshot: freezeHolderSnapshot(bond.holders ?? []) } : {}),
    pricePerUnitLocal,
    amountLocal,
    turn: input.turn,
    status: "open",
    ...(exactFailedEstate ? { resolutionSale: true as const } : {}),
    createdAt: now,
    updatedAt: now,
  };
  try {
    await bankTreasuryTradesCollection<BankTreasuryTradeReceipt>(db).insertOne(receipt);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code !== 11000) throw error;
    const saved = await bankTreasuryTradesCollection<BankTreasuryTradeReceipt>(db).findOne({
      _id: tradeId,
    });
    if (
      !saved ||
      saved.bankId.toString() !== input.bankId.toString() ||
      saved.bondId.toString() !== input.bondId.toString() ||
      saved.side !== input.side ||
      saved.requestedUnits !== units ||
      Boolean(saved.primary) !== Boolean(input.primary) ||
      (saved.primary && saved.primary.maxCostLocal !== input.maxCostLocal) ||
      saved.charteredTurn !== charter.charteredTurn
    ) {
      throw new Error("Treasury trade key is already bound to a different frozen intent");
    }
    if (sweep) sweep.pools.clear();
    const terminal = terminalTradeResult(saved);
    if (terminal) return terminal;
    return runReceipt(db, saved, input.policy, input.skipMark, sweep?.cashFloorContext);
  }
  const settled = await runReceipt(
    db,
    receipt,
    input.policy,
    input.skipMark,
    sweep?.cashFloorContext
  );
  if (sweep && settled.status === "completed") {
    const pool = sweep.pools.get(charter.currency);
    if (pool) pool.cashLocal = (pool.cashLocal ?? 0) + settled.amountLocal;
  } else if (sweep && settled.status === "pending") {
    sweep.pools.clear();
  }
  return settled;
}

/** Resume open receipts before any new automatic sweep orders. */
export async function recoverBankTreasuryTrades(
  db: Db,
  policy: BankingPolicySnapshot,
  limit = 100
): Promise<{ completed: number; pending: number; rejected: number }> {
  if (!policy.bankTreasury) return { completed: 0, pending: 0, rejected: 0 };
  const receipts = await bankTreasuryTradesCollection<BankTreasuryTradeReceipt>(db)
    .find({ status: "open" })
    .sort({ createdAt: 1, _id: 1 })
    .limit(limit)
    .toArray();
  const summary = { completed: 0, pending: 0, rejected: 0 };
  for (const receipt of receipts) {
    const result = await runReceipt(db, receipt, policy);
    summary[result.status] += 1;
  }
  return summary;
}

/** Sell actual pool depth before a failed estate's cash waterfall closes. */
export async function liquidateFailedBankTreasury(
  db: Db,
  bankId: ObjectId,
  policy: BankingPolicySnapshot,
  turn: number
): Promise<{ soldUnits: number; proceedsLocal: number; pending: boolean; error?: string }> {
  if (!policy.bankTreasury) return { soldUnits: 0, proceedsLocal: 0, pending: false };
  const recovery = await recoverBankTreasuryTrades(db, policy);
  if (recovery.pending > 0) {
    return {
      soldUnits: 0,
      proceedsLocal: 0,
      pending: true,
      error: "A prior treasury trade is still settling",
    };
  }
  const bank = await corporationsCollection<BankState>(db).findOne(
    {
      _id: bankId,
      "bankCharter.status": "failed",
      $or: [
        { "bankCharter.depositorsResolvedTurn": null },
        { "bankCharter.depositorsResolvedTurn": { $exists: false } },
      ],
    },
    { projection: { bankCharter: 1 } }
  );
  const charter = bank?.bankCharter;
  if (!charter) return { soldUnits: 0, proceedsLocal: 0, pending: false };
  const bonds = await bondsCollection(db)
    .find({
      issuerType: "sovereign",
      matured: { $ne: true },
      defaulted: { $ne: true },
      // A due bond is being redeemed at par through the bank maturity claim,
      // which pays this estate's vault while it is open and deposit insurance
      // once it closes. Its frozen quote refuses holder trades, so selling it
      // here would only fail and hold the whole waterfall.
      maturityTurn: { $gt: turn },
      sovereignMaturityClaim: { $exists: false },
      holders: {
        $elemMatch: {
          bankId,
          charteredTurn: charter.charteredTurn,
          bankTreasuryTradeId: { $exists: false },
          units: { $gt: 0 },
        },
      },
    })
    .sort({ maturityTurn: 1, _id: 1 })
    .toArray();
  let soldUnits = 0;
  let proceedsLocal = 0;
  for (const initial of bonds) {
    while (true) {
      const bond = await bondsCollection(db).findOne({ _id: initial._id });
      if (!bond || bond.matured || bond.defaulted) break;
      const lots = activeHolderUnits(bond.holders ?? [], bankId, charter.charteredTurn);
      if (lots <= 0) break;
      const quoteState = await loadQuoteForTrade(db, bond, charter.currency, turn);
      const units = Math.min(lots, quoteState.quote.depthUnitsAtBid);
      if (units <= 0) break;
      const receiptSequence = await bankTreasuryTradesCollection<BankTreasuryTradeReceipt>(
        db
      ).countDocuments({
        bankId,
        charteredTurn: charter.charteredTurn,
        bondId: bond._id,
        turn,
        resolutionSale: true,
      });
      const result = await tradeBankTreasuryBill(db, {
        bankId,
        bondId: bond._id,
        side: "sell",
        units,
        turn,
        policy,
        tradeId: `estate-sale-${bankId.toHexString()}-${charter.charteredTurn}-${turn}-${bond._id.toHexString()}-${receiptSequence}`,
        allowFailedEstate: true,
      });
      if (result.status === "pending") {
        return {
          soldUnits,
          proceedsLocal,
          pending: true,
          error: result.error ?? "Estate treasury sale is still settling",
        };
      }
      if (result.status === "rejected")
        return { soldUnits, proceedsLocal, pending: false, error: result.error };
      soldUnits += result.units;
      proceedsLocal = roundLocal(proceedsLocal + result.amountLocal, charter.currency);
    }
  }
  return { soldUnits, proceedsLocal, pending: false };
}

/** Recompute the charter-epoch mark; its source remains the actual bond holders and pool bids. */
export async function refreshBankTreasuryMark(
  db: Db,
  bankId: ObjectId,
  policy: BankingPolicySnapshot,
  turn: number,
  preloaded?: TreasuryReadSnapshot,
  bankCharter?: BankCharter
): Promise<number> {
  if (!policy.bankTreasury) return 0;
  const charter =
    bankCharter ??
    (
      await corporationsCollection<BankState>(db).findOne(
        { _id: bankId, "bankCharter.status": { $in: ["active", "failed"] } },
        { projection: { bankCharter: 1 } }
      )
    )?.bankCharter;
  if (!charter) return 0;
  return markBankTreasury(db, bankId, charter, turn, preloaded);
}

/**
 * Re-mark a bank right after a sovereign maturity paid face value into its
 * vault.
 *
 * The banking phase marks treasuries before the bond phase redeems them, so
 * until the next banking phase the vault holds the redemption cash AND the
 * mark still values the matured lots: the same money counted twice, inflating
 * equity, the withdrawable figure, and the supervisor's rating for that
 * window. The bond is flagged matured only by the last projection of its own
 * payout, which can land after this runs, so the caller names the bonds it
 * just redeemed and the mark leaves them out whatever their flag says.
 */
export async function remarkBankTreasuryAfterMaturity(
  db: Db,
  bankId: ObjectId,
  turn: number,
  redeemedBondIds: ReadonlySet<string> = new Set()
): Promise<number | null> {
  const bank = await corporationsCollection<BankState>(db).findOne(
    { _id: bankId, "bankCharter.status": { $in: ["active", "failed"] } },
    { projection: { bankCharter: 1 } }
  );
  if (!bank?.bankCharter) return null;
  return markBankTreasury(db, bankId, bank.bankCharter, turn, { redeemedBondIds });
}

/** Automatic cash sweep. Trade IDs are stable across a turn replay. */
export async function sweepBankTreasury(
  db: Db,
  bankId: ObjectId,
  policy: BankingPolicySnapshot,
  turn: number,
  preloaded?: TreasuryReadSnapshot
): Promise<{ trades: number; completed: number; pending: number }> {
  if (!policy.bankTreasury) return { trades: 0, completed: 0, pending: 0 };
  let preloadedOverview: BankTreasuryOverview | null | undefined;
  let bank = preloaded?.bank;
  if (bank?.bankCharter) {
    const opening = bank.bankCharter;
    if (
      opening.status !== "active" ||
      !opening.sovereignTreasuryAutoSweep ||
      opening.lastTreasurySweepTurn === turn ||
      !((opening.cashReserves ?? 0) > 0)
    )
      return { trades: 0, completed: 0, pending: 0 };
    const cashFloor = await bankCashFloor(
      db,
      opening,
      savingsReadsAuthoritative(policy, opening.currency),
      bankId,
      preloaded?.cashFloorContext
    );
    if ((opening.cashReserves ?? 0) <= cashFloor.floorLocal)
      return { trades: 0, completed: 0, pending: 0 };
    preloadedOverview = await getBankTreasuryOverview(db, bankId, policy, turn, {
      bonds: preloaded?.bonds,
      pools: preloaded?.pools,
      bank,
      cashFloor,
      includePrimaryOffers: false,
    });
  } else {
    preloadedOverview = await getBankTreasuryOverview(db, bankId, policy, turn, {
      ...preloaded,
      includePrimaryOffers: false,
    });
    bank =
      (await corporationsCollection<BankState>(db).findOne(
        { _id: bankId, "bankCharter.status": "active" },
        { projection: { bankCharter: 1 } }
      )) ?? undefined;
  }
  const overview = preloadedOverview;
  const openingCharter = bank?.bankCharter;
  if (
    !overview?.autoSweep ||
    overview.spendableCash <= 0 ||
    !openingCharter ||
    openingCharter.lastTreasurySweepTurn === turn
  )
    return { trades: 0, completed: 0, pending: 0 };
  // Net assets as the solvency pass reads them, on the mark this turn just
  // refreshed. The plan may spend at most this on the ask-to-bid loss.
  const netAssets =
    bankEquity(openingCharter, {
      playerDepositsAreLiabilities: savingsReadsAuthoritative(policy, openingCharter.currency),
    }) + Math.max(0, openingCharter.propBookMarkValue ?? 0);
  const plannedTrades = planBankTreasurySweep(
    overview.positions.map((position): BankTreasurySweepCandidate => ({
      bondId: position.bondId,
      remainingTurns: position.remainingTurns,
      publicFloatUnits: position.publicFloatUnits ?? 0,
      askPerUnitLocal: position.askPerUnitLocal,
      bidPerUnitLocal: position.bidPerUnitLocal,
      annualizedContractYieldPercent:
        position.annualizedContractYieldPercent ?? Number.NEGATIVE_INFINITY,
      eligible: position.eligibleToBuy,
    })),
    overview.cashReserves,
    overview.cashFloor.floorLocal,
    overview.fundingRatePercent,
    Math.max(0, netAssets)
  );
  const currency = openingCharter.currency;
  const quotePools = preloaded?.sweepPools ?? new Map<CurrencyCode, BondPoolQuoteSnapshot>();
  if (plannedTrades.length > 0 && !quotePools.has(currency)) {
    const pools = preloaded?.sweepPools
      ? await loadBondPoolsByCurrency(db)
      : (preloaded?.pools ?? (await loadBondPoolsByCurrency(db)));
    quotePools.set(currency, { ...poolSnapshot(pools.get(currency)) });
  }
  let trades = 0;
  let completed = 0;
  let pending = 0;
  for (const planned of plannedTrades) {
    const current = await corporationsCollection<BankState>(db).findOne(
      { _id: bankId },
      { projection: { bankCharter: 1 } }
    );
    const charter = current?.bankCharter;
    if (!charter || charter.status !== "active") break;
    const sameCharter =
      charter.charteredTurn === openingCharter.charteredTurn && charter.currency === currency;
    if (!sameCharter) break;
    const freshFloor = await bankCashFloor(
      db,
      charter,
      savingsReadsAuthoritative(policy, charter.currency),
      bankId,
      preloaded?.cashFloorContext
    );
    if ((charter.cashReserves ?? 0) <= freshFloor.floorLocal) break;
    const tradeId = `sweep-${bankId.toHexString()}-${charter.charteredTurn}-${turn}-${planned.bondId}`;
    const result = await tradeBankTreasuryBill(
      db,
      {
        bankId,
        bondId: new ObjectId(planned.bondId),
        side: "buy",
        units: planned.units,
        turn,
        policy,
        tradeId,
        automaticSweep: true,
        skipMark: true,
      },
      { pools: quotePools, cashFloorContext: preloaded?.cashFloorContext }
    );
    trades += 1;
    if (result.status === "completed") completed += 1;
    if (result.status === "pending") pending += 1;
    if (result.status === "rejected") break;
  }
  if (trades > 0) {
    const current = await corporationsCollection<BankState>(db).findOne(
      { _id: bankId },
      { projection: { bankCharter: 1 } }
    );
    if (current?.bankCharter) {
      const mark = await markBankTreasury(db, bankId, current.bankCharter, turn, {
        skipWrite: !!preloaded?.deferMark,
      });
      if (mark !== (openingCharter.sovereignTreasuryMarkValue ?? 0))
        preloaded?.deferMark?.(current.bankCharter, mark);
    }
  }
  await corporationsCollection(db).updateOne(
    {
      _id: bankId,
      "bankCharter.status": "active",
      "bankCharter.charteredTurn": openingCharter.charteredTurn,
      "bankCharter.lastTreasurySweepTurn": { $ne: turn },
    },
    { $set: { "bankCharter.lastTreasurySweepTurn": turn, updatedAt: new Date() } }
  );
  return { trades, completed, pending };
}

/** Force marks and open trades to be advanced from the banking turn only when enabled. */
export async function processBankTreasuryTurn(
  db: Db,
  turn: number,
  policy: BankingPolicySnapshot
): Promise<{
  banksMarked: number;
  tradesCompleted: number;
  tradesPending: number;
  sweepsCompleted: number;
}> {
  if (!policy.bankTreasury)
    return { banksMarked: 0, tradesCompleted: 0, tradesPending: 0, sweepsCompleted: 0 };
  const recovered = await recoverBankTreasuryTrades(db, policy);
  if (recovered.pending > 0)
    throw new Error("Bank treasury has a trade receipt that remains partial after recovery");
  const banks = await corporationsCollection<BankState>(db)
    .find({ "bankCharter.status": "active" })
    .project<Pick<BankState, "_id" | "bankCharter">>({ _id: 1, bankCharter: 1 })
    .toArray();
  const [sovereignBonds, pools, cashFloorContext] = await Promise.all([
    bondsCollection(db)
      .find({ issuerType: "sovereign", matured: { $ne: true }, defaulted: { $ne: true } })
      .project<Bond>({
        _id: 1,
        issuerType: 1,
        issuerName: 1,
        countryId: 1,
        currencyCode: 1,
        couponRate: 1,
        maturityTurn: 1,
        marketPrice: 1,
        publicFloat: 1,
        unsoldUnits: 1,
        holders: 1,
        defaulted: 1,
        matured: 1,
        sovereignMaturityClaim: 1,
      })
      .toArray(),
    loadBondPoolsByCurrency(db),
    loadCashFloorContext(db, banks),
  ]);
  const bondsByCurrency = new Map<string, Bond[]>();
  for (const bond of sovereignBonds) {
    const currency = bondPoolCurrency(bond);
    const rows = bondsByCurrency.get(currency) ?? [];
    rows.push(bond);
    bondsByCurrency.set(currency, rows);
  }
  let tradesCompleted = 0;
  let tradesPending = 0;
  let sweepsCompleted = 0;
  // Partition banks by charter currency so disjoint currency bond pools and
  // bank documents mark and sweep concurrently without cross-bank races.
  const byCurrency = new Map<string, Pick<BankState, "_id" | "bankCharter">[]>();
  for (const bank of banks) {
    if (!bank.bankCharter) continue;
    const key = String(bank.bankCharter.currency ?? "USD");
    const list = byCurrency.get(key);
    if (list) list.push(bank);
    else byCurrency.set(key, [bank]);
  }
  const markOps = new Map<
    string,
    {
      updateOne: Pick<UpdateOneModel<Corporation>, "filter"> & {
        update: { $set: Record<string, number> };
      };
    }
  >();
  const saveMark = (bankId: ObjectId, charter: BankCharter, mark: number) => {
    markOps.set(bankId.toHexString(), {
      updateOne: {
        filter: {
          _id: bankId,
          "bankCharter.currency": charter.currency,
          "bankCharter.charteredTurn": charter.charteredTurn,
        },
        update: {
          $set: {
            "bankCharter.sovereignTreasuryMarkValue": mark,
            "bankCharter.lastTreasuryMarkTurn": turn,
          },
        },
      },
    });
  };
  await boundedParallelMap([...byCurrency.entries()], 8, async ([currency, currencyBanks]) => {
    const code = currency as CurrencyCode;
    const sweepPools = new Map([[code, { ...poolSnapshot(pools.get(code)) }]]);
    const preloaded = {
      bonds: bondsByCurrency.get(currency) ?? [],
      pools,
      cashFloorContext,
      sweepPools,
    };
    const marks = await Promise.all(
      currencyBanks.map(async (bank) => ({
        bank,
        mark: await markBankTreasury(db, bank._id, bank.bankCharter!, turn, {
          ...preloaded,
          skipWrite: true,
        }),
      }))
    );
    for (const { bank, mark } of marks) {
      if (mark !== (bank.bankCharter!.sovereignTreasuryMarkValue ?? 0))
        saveMark(bank._id, bank.bankCharter!, mark);
      if (bank.bankCharter?.sovereignTreasuryAutoSweep) {
        const sweep = await sweepBankTreasury(db, bank._id, policy, turn, {
          ...preloaded,
          deferMark: (charter, finalMark) => saveMark(bank._id, charter, finalMark),
          bank: {
            ...bank,
            bankCharter: {
              ...bank.bankCharter,
              sovereignTreasuryMarkValue: mark ?? bank.bankCharter.sovereignTreasuryMarkValue,
            },
          },
        });
        tradesCompleted += sweep.completed;
        tradesPending += sweep.pending;
        sweepsCompleted += sweep.completed;
      }
    }
  });
  if (markOps.size)
    await corporationsCollection(db).bulkWrite(
      [...markOps.values()].map(({ updateOne }) => ({
        updateOne: {
          ...updateOne,
          update: { $set: { ...updateOne.update.$set, updatedAt: new Date() } },
        },
      })),
      { ordered: false }
    );
  if (tradesPending > 0)
    throw new Error("Bank treasury automatic sweep remains partial after recovery");
  return { banksMarked: banks.length, tradesCompleted, tradesPending, sweepsCompleted };
}
