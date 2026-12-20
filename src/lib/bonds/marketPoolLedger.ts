import { boundSession, unboundDb } from "@/lib/db/sessionDb";
/**
 * Bond-pool accounting records actual upkeep, issuer receipts, secondary trades
 * and refunds via witnessBondPoolCash. Modeled liquidity remains excluded
 * inventory; primary financing keeps its own journal. Phase snapshots batch reads.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import * as Sentry from "@sentry/nextjs";
import type { ClientSession, Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { BondMarketPoolFlowKind } from "@/lib/db/types/bondMarketPool";
import type { FinancialTxType } from "@/lib/db/types/financialTxLog";
import { accountId, mintSinkAccount } from "@/lib/ledger/accounts";
import type { LedgerEntryInput } from "@/lib/ledger/types";
import { emitLedgerEntries } from "@/lib/ledger/emit";
import { ledgerTurnFromClock } from "@/lib/ledger/ledgerTurn";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

export interface BondPoolLedgerContext {
  turn: number;
  rates: ReadonlyMap<string, number>;
  /** A phase-owned batch; direct callers publish immediately. */
  pendingEntries?: LedgerEntryInput[];
}

/** Load once for a bond turn, from the same database as the cash writer. */
export async function loadBondPoolLedgerContext(
  db: Db,
  turn?: number
): Promise<BondPoolLedgerContext | null> {
  try {
    const config = await gameConfigCollection<{ _id: string; ledgerShadow?: boolean }>(db).findOne(
      { _id: "default" },
      { projection: { ledgerShadow: 1 } }
    );
    if (config?.ledgerShadow !== true) return null;
    const [rates, state] = await Promise.all([
      exchangeRatesCollection<{ currencyCode: string; rate: number }>(db)
        .find({}, { projection: { currencyCode: 1, rate: 1 } })
        .toArray(),
      turn === undefined
        ? gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne(
            { _id: "current" },
            { projection: { currentTurn: 1 } }
          )
        : Promise.resolve(null),
    ]);
    const resolvedTurn =
      turn ??
      (state?.currentTurn === undefined ? undefined : ledgerTurnFromClock(state.currentTurn));
    if (resolvedTurn === undefined || !Number.isInteger(resolvedTurn)) {
      throw new Error("Bond-pool ledger witness requires a turn");
    }
    return { turn: resolvedTurn, rates: new Map(rates.map((r) => [r.currencyCode, r.rate])) };
  } catch (error) {
    Sentry.captureException(error, { extra: { phase: "loadBondPoolLedgerContext" } });
    return null;
  }
}

interface PoolLedgerScope {
  db: Db;
  context: () => Promise<BondPoolLedgerContext | null>;
  shareWithSessions?: true;
}
const poolLedgerScope = new AsyncLocalStorage<PoolLedgerScope>();

/** Reuse the phase's stable rates and shared batch, never another world's context. */
export async function currentBondPoolLedgerContext(db: Db): Promise<BondPoolLedgerContext | null> {
  const scope = poolLedgerScope.getStore();
  if (scope?.db === db) return scope.context();
  if (scope?.shareWithSessions && scope.db === unboundDb(db)) {
    const snapshot = await scope.context();
    if (snapshot) return snapshot;
  }
  return loadBondPoolLedgerContext(db);
}

/** Load lazily once per phase and flush every landed cash witness, including on errors. */
export async function withBondPoolLedgerSnapshot<T>(
  db: Db,
  turn: number | undefined,
  work: () => Promise<T>
): Promise<T> {
  if (poolLedgerScope.getStore()?.db === db) return work();
  let loaded: Promise<BondPoolLedgerContext | null> | undefined;
  const state: { batch: BondPoolLedgerContext | null } = { batch: null };
  const context = () =>
    (loaded ??= loadBondPoolLedgerContext(db, turn).then((value) => {
      state.batch = value ? { ...value, pendingEntries: [] } : null;
      return state.batch;
    }));
  try {
    return await poolLedgerScope.run({ db, context, shareWithSessions: true }, work);
  } finally {
    if (loaded) await loaded;
    if (state.batch) await emitLedgerEntries(db, state.batch.pendingEntries!);
  }
}

const FLOW_ACCOUNTING: Partial<
  Record<
    BondMarketPoolFlowKind,
    {
      txType: FinancialTxType;
      reason: string;
    }
  >
> = {
  purchasesIn: { txType: "bond_purchase", reason: "bond_principal_investment" },
  salesOut: { txType: "bond_sell", reason: "bond_principal_investment" },
  inflowIn: { txType: "bond_pool_inflow", reason: "bond_pool_excluded_liquidity" },
  sweepOut: { txType: "bond_pool_sweep", reason: "bond_pool_excluded_liquidity" },
  couponsIn: { txType: "bond_coupon", reason: "bond_coupon_settlement" },
  maturitiesIn: { txType: "bond_maturity", reason: "bond_settlement" },
  retiredIn: { txType: "bond_buyback", reason: "bond_settlement" },
};

/** Called only after a successful cash write, using its rounded native amount. */
export async function witnessBondPoolCash(
  db: Db,
  currency: CurrencyCode,
  amount: number,
  kind: BondMarketPoolFlowKind,
  now: Date,
  options?: { ledgerContext?: BondPoolLedgerContext | null; session?: ClientSession }
): Promise<void> {
  const accounting = FLOW_ACCOUNTING[kind];
  // Primary placement remains owned by its financing journal. Secondary cash
  // and its refunds use this same pool-side writer, separate from wallet rows.
  if (!accounting) return;
  const context =
    options?.ledgerContext === undefined
      ? await currentBondPoolLedgerContext(db)
      : options.ledgerContext;
  if (!context) return;
  const rate = context.rates.get(currency);
  // Match bond_pool valuation in collectBalances, including its missing-rate fallback.
  const anchorAmount = !rate || rate <= 0 ? amount : amount / rate;
  const entry: LedgerEntryInput = {
    turn: context.turn,
    createdAt: now,
    txType: accounting.txType,
    emitSite: `bonds/marketPool:${kind}`,
    legs: [
      {
        account: accountId("bond_pool", currency, currency),
        amount,
        currencyCode: currency,
        anchorAmount,
        role: "primary",
      },
      {
        account: mintSinkAccount(anchorAmount, accounting.reason, currency),
        amount: -amount,
        currencyCode: currency,
        anchorAmount: -anchorAmount,
        role: "contra",
      },
    ],
  };
  if (context.pendingEntries && !options?.session && !boundSession(db)) {
    context.pendingEntries.push(entry);
  } else {
    await emitLedgerEntries(
      db,
      [entry],
      options?.session ? { session: options.session } : undefined
    );
  }
}

/**
 * Witness a conserved transfer between same-currency `centralBanks.externalBroadMoney`
 * and `bondMarketPools.cashLocal`. Pairs `bond_pool` directly with `external_deposits`
 * so observed M2 and money-supply net drift remain zero.
 */
export async function witnessBondPoolDepositTransfer(
  db: Db,
  input: {
    currency: CurrencyCode;
    direction: "allocate" | "return";
    amountLocal: number;
    bankMoves: readonly { bankId: string; amountLocal: number }[];
    now: Date;
    ledgerContext?: BondPoolLedgerContext | null;
    session?: ClientSession;
  }
): Promise<void> {
  if (!(input.amountLocal > 0) || input.bankMoves.length === 0) return;
  const context =
    input.ledgerContext === undefined
      ? await currentBondPoolLedgerContext(db)
      : input.ledgerContext;
  if (!context) return;
  const rate = context.rates.get(input.currency);
  const toAnchor = (value: number) => (!rate || rate <= 0 ? value : value / rate);
  const poolSign = input.direction === "allocate" ? 1 : -1;
  const bankSign = -poolSign;
  const poolAnchor = toAnchor(input.amountLocal);
  let remainingAnchor = poolAnchor;
  const bankLegs = input.bankMoves.map((move, idx) => {
    const moveAnchor =
      idx === input.bankMoves.length - 1 ? remainingAnchor : toAnchor(move.amountLocal);
    remainingAnchor -= moveAnchor;
    return {
      account: accountId("external_deposits", move.bankId, input.currency),
      amount: bankSign * move.amountLocal,
      currencyCode: input.currency,
      anchorAmount: bankSign * moveAnchor,
      role: "contra" as const,
    };
  });
  const entry: LedgerEntryInput = {
    turn: context.turn,
    createdAt: input.now,
    txType: input.direction === "allocate" ? "bond_pool_inflow" : "bond_pool_sweep",
    emitSite:
      input.direction === "allocate"
        ? "bonds/marketPool:depositAllocationIn"
        : "bonds/marketPool:depositReturnOut",
    legs: [
      {
        account: accountId("bond_pool", input.currency, input.currency),
        amount: poolSign * input.amountLocal,
        currencyCode: input.currency,
        anchorAmount: poolSign * poolAnchor,
        role: "primary",
      },
      ...bankLegs,
    ],
  };
  if (context.pendingEntries && !input.session && !boundSession(db)) {
    context.pendingEntries.push(entry);
  } else {
    await emitLedgerEntries(db, [entry], input.session ? { session: input.session } : undefined);
  }
}

/** Publish one batch even if a later phase operation fails after moving cash. */
export async function withBondPoolLedgerBatch<T>(
  db: Db,
  context: BondPoolLedgerContext | null,
  work: (context: BondPoolLedgerContext | null) => Promise<T>
): Promise<T> {
  const batch = context ? { ...context, pendingEntries: [] as LedgerEntryInput[] } : null;
  try {
    return await poolLedgerScope.run({ db, context: async () => batch }, () => work(batch));
  } finally {
    if (batch) await emitLedgerEntries(db, batch.pendingEntries);
  }
}
