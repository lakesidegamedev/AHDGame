import { boundSession } from "@/lib/db/sessionDb";
/**
 * Treasury cash witnesses for event-driven flows: state enterprises,
 * nationalization and privatization, crisis responses, settlement plays and
 * peace terms. Treasury legs use the balance snapshot's treasury valuation;
 * both sides of a transfer share the flow's settlement reason so the
 * money-supply check nets them, and a capex grant sinks into the plant it buys.
 * A leg whose counterparty rows settle against a pass-through corporation books
 * its contra on that corporation too.
 */
import * as Sentry from "@sentry/nextjs";
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { treasuryAnchorValuation } from "@/lib/budget/rules/treasuryAccrual";
import { accountId, mintSinkAccount } from "@/lib/ledger/accounts";
import { snapshotTreasuryCurrency } from "@/lib/ledger/balanceSnapshot";
import { emitLedgerEntries } from "@/lib/ledger/emit";
import { ledgerTurnFromClock } from "@/lib/ledger/ledgerTurn";
import type { LedgerEntryInput } from "@/lib/ledger/types";
import type { FinancialTxType } from "@/lib/db/types/financialTxLog";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import {
  loadResetTreasuryCashTargetsFromGameState,
  type ResetTreasuryCashTarget,
} from "@/lib/resetFinance/treasuryTarget";

/**
 * Each flow's transaction type and settlement reason. Event-driven flows reuse
 * their counterparty row's type and reason so the money-supply check nets the
 * treasury leg against it.
 */
export const FLOW_ACCOUNTING = {
  soe_remittance: { txType: "soe_remittance", reason: "soe_remittance" },
  soe_treasury_draw: { txType: "soe_treasury_draw", reason: "soe_treasury_draw" },
  soe_loss_backing: { txType: "soe_loss_backing", reason: "soe_loss_backing" },
  soe_capex_grant: { txType: "soe_capex_grant", reason: "soe_capex_grant" },
  nationalization_compensation: {
    txType: "nationalization_compensation",
    reason: "nationalization_compensation",
  },
  group_loss_relief: { txType: "corp_group_relief", reason: "corporate_group_transfer" },
  regulatory_fine: { txType: "corp_fine", reason: "regulatory_fine" },
  // Whole-corporation nationalization: the treasury funds the shareholder pool and
  // receives the public float's slice. Both pass through the seized corporation,
  // where the holders' share_buyout_payout rows settle.
  nationalization_buyout_pool: {
    txType: "share_buyout_outflow",
    reason: "nationalization_compensation",
  },
  nationalization_buyout_float: {
    txType: "share_buyout_payout",
    reason: "nationalization_compensation",
  },
  // A dissolved corporation's remaining cash leaves it for its CEO, the treasury
  // or a National Corporation.
  corporation_liquidation: {
    txType: "corp_dissolution_distribution",
    reason: "corporation_liquidation",
  },
  // IPO float proceeds credit the treasury with no payer: a named mint.
  privatization_ipo: { txType: "privatization_ipo_proceeds", reason: "privatization_ipo" },
  // Auction bids leave the bidder into escrow; refunds and the winning amount
  // leave escrow, so all three share one reason.
  privatization_bid_escrow: {
    txType: "privatization_bid_escrow",
    reason: "privatization_auction_escrow",
  },
  privatization_bid_refund: {
    txType: "privatization_bid_refund",
    reason: "privatization_auction_escrow",
  },
  privatization_auction_proceeds: {
    txType: "privatization_auction_proceeds",
    reason: "privatization_auction_escrow",
  },
  // A crisis response the government pays for, with no modeled recipient.
  crisis_response: { txType: "crisis_response_cost", reason: "crisis_response" },
  // Emergency aid leaves the sender; a failed aid vote refunds it under the same reason.
  crisis_aid: { txType: "crisis_aid", reason: "crisis_aid" },
  // Settlement crisis plays and the mobilisation levy, with no modeled recipient.
  settlement_play: { txType: "settlement_play_cost", reason: "settlement_play" },
  settlement_mobilisation: {
    txType: "settlement_mobilisation_levy",
    reason: "settlement_mobilisation",
  },
  // A peace indemnity leaves one treasury for another, in each one's currency.
  peace_indemnity: { txType: "peace_indemnity", reason: "peace_indemnity" },
  // Nation-funded frontier programme points, with no modeled recipient.
  frontier_programme: { txType: "crisis_response_cost", reason: "frontier_programme" },
  // An index listing petition paid to the treasury when nobody holds the seat.
  index_listing_lobbying: { txType: "index_listing_lobbying", reason: "index_listing_lobbying" },
  // Temporary legislative stimulus check disbursement to households.
  stimulus_checks: { txType: "gov_budget_transfer", reason: "stimulus_checks" },
} as const satisfies Record<string, { txType: FinancialTxType; reason: string }>;

export type TreasuryCashFlow = keyof typeof FLOW_ACCOUNTING;

export interface TreasuryCashContext {
  turn: number;
  preset: string;
  ledgerShadowEnabled?: boolean;
  treasuryCashLedgerEnabled?: boolean;
  rates: ReadonlyMap<string, number>;
  treasuryCurrencies: ReadonlyMap<string, CurrencyCode>;
  resetTreasuryTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>;
  /** A phase-owned batch; direct callers publish immediately. */
  pending?: LedgerEntryInput[];
}

/** `context: undefined` loads one for an immediate witness; `null` means shadow accounting is off. */
export interface TreasuryCashOptions {
  context?: TreasuryCashContext | null;
}

export type TreasuryCashAccount =
  | { kind: "government"; countryId: CountryId }
  | { kind: "corporation"; corpId: string; currency: CurrencyCode }
  | { kind: "character"; characterId: string; currency: CurrencyCode };

/** One projected read per phase, from the same database as the cash writer. */
export async function loadTreasuryCashContext(
  db: Db,
  turn?: number
): Promise<TreasuryCashContext | null> {
  try {
    const config = await gameConfigCollection<{
      _id: string;
      ledgerShadow?: boolean;
      treasuryCashLedgerEnabled?: boolean;
    }>(db).findOne(
      { _id: "default" },
      { projection: { ledgerShadow: 1, treasuryCashLedgerEnabled: 1 } }
    );
    const ledgerShadowEnabled = config?.ledgerShadow === true;
    const treasuryCashLedgerEnabled = config?.treasuryCashLedgerEnabled === true;
    if (!ledgerShadowEnabled && !treasuryCashLedgerEnabled) return null;
    const [state, rates, budgets] = await Promise.all([
      gameStateCollection<{
        _id: string;
        currentTurn: number;
        preset?: string;
        resetWorldId?: string;
        metricsSystemVersion?: string;
        cabinetSystemVersion?: string;
        resetVersionSeeds?: Record<string, Record<string, string>>;
      }>(db).findOne(
        { _id: "current" },
        {
          projection: {
            currentTurn: 1,
            preset: 1,
            resetWorldId: 1,
            metricsSystemVersion: 1,
            cabinetSystemVersion: 1,
            resetVersionSeeds: 1,
          },
        }
      ),
      exchangeRatesCollection<{ currencyCode: string; rate: number }>(db)
        .find({}, { projection: { currencyCode: 1, rate: 1 } })
        .toArray(),
      federalBudgetCollection<{ countryId: string; currencyCode?: CurrencyCode }>(db)
        .find({}, { projection: { countryId: 1, currencyCode: 1 } })
        .toArray(),
    ]);
    const resetTreasuryTargets = treasuryCashLedgerEnabled
      ? await loadResetTreasuryCashTargetsFromGameState(db, state)
      : undefined;
    const resolvedTurn =
      turn ??
      (state?.currentTurn === undefined ? undefined : ledgerTurnFromClock(state.currentTurn));
    if (resolvedTurn === undefined || !Number.isInteger(resolvedTurn)) {
      throw new Error("Treasury cash witness requires a turn");
    }
    return {
      turn: resolvedTurn,
      preset: state?.preset ?? DEFAULT_SEED_PRESET,
      ledgerShadowEnabled,
      treasuryCashLedgerEnabled,
      rates: new Map(rates.map((row) => [row.currencyCode, row.rate])),
      treasuryCurrencies: new Map(
        budgets.map((row) => [row.countryId, snapshotTreasuryCurrency(row)])
      ),
      ...(resetTreasuryTargets && resetTreasuryTargets.size > 0 ? { resetTreasuryTargets } : {}),
    };
  } catch (error) {
    Sentry.captureException(error, { extra: { phase: "loadTreasuryCashContext" } });
    throw error;
  }
}

/** Resolve once so both legs of a transfer share one context. */
export async function resolveTreasuryCashOptions(
  db: Db,
  options?: TreasuryCashOptions
): Promise<TreasuryCashOptions> {
  return options?.context === undefined ? { context: await loadTreasuryCashContext(db) } : options;
}

/** Called only after the authoritative write landed, with its signed native amount. */
export async function witnessTreasuryCash(
  db: Db,
  options: TreasuryCashOptions | undefined,
  input: {
    flow: TreasuryCashFlow;
    account: TreasuryCashAccount;
    amount: number;
    now: Date;
    site: string;
    /** Settle against this corporation, which passes the cash through, instead of a mint or sink. */
    passThroughCorpId?: string;
  }
): Promise<void> {
  if (!Number.isFinite(input.amount) || input.amount === 0) return;
  try {
    const { context } = await resolveTreasuryCashOptions(db, options);
    if (!context || context.ledgerShadowEnabled === false) return;
    const { account } = input;
    let ledgerAccount: string;
    let currency: CurrencyCode;
    let anchorRate: number;
    if (account.kind === "government") {
      currency =
        context.treasuryCurrencies.get(account.countryId) ??
        snapshotTreasuryCurrency({ countryId: account.countryId });
      ledgerAccount = accountId("government", account.countryId, currency);
      anchorRate = treasuryAnchorValuation({
        countryId: account.countryId,
        currencyCode: currency,
        preset: context.preset,
        observedRate: context.rates.get(currency),
      }).anchorRate;
    } else {
      currency = account.currency;
      ledgerAccount =
        account.kind === "corporation"
          ? accountId("corporation", account.corpId, currency)
          : accountId("character", account.characterId, currency);
      const rate = context.rates.get(currency);
      // Same missing-rate fallback as the snapshot's corporation and wallet valuation.
      anchorRate = !rate || rate <= 0 ? 1 : rate;
    }
    const anchorAmount = input.amount / anchorRate;
    const entry: LedgerEntryInput = {
      turn: context.turn,
      createdAt: input.now,
      txType: FLOW_ACCOUNTING[input.flow].txType,
      // Sites outside this module name their own path.
      emitSite: input.site.includes("/") ? input.site : `nationalization/${input.site}`,
      legs: [
        {
          account: ledgerAccount,
          amount: input.amount,
          currencyCode: currency,
          anchorAmount,
          role: "primary",
        },
        {
          account: input.passThroughCorpId
            ? accountId("corporation", input.passThroughCorpId, currency)
            : mintSinkAccount(anchorAmount, FLOW_ACCOUNTING[input.flow].reason, currency),
          amount: -input.amount,
          currencyCode: currency,
          anchorAmount: -anchorAmount,
          role: "contra",
        },
      ],
    };
    if (context.pending) context.pending.push(entry);
    else await emitLedgerEntries(db, [entry]);
  } catch (error) {
    Sentry.captureException(error, { extra: { phase: "witnessTreasuryCash", site: input.site } });
    if (boundSession(db)) throw error;
  }
}

/** Publish one batch even if later work in the phase fails after cash moved. */
export async function withTreasuryCashBatch<T>(
  db: Db,
  context: TreasuryCashContext | null,
  work: (options: TreasuryCashOptions) => Promise<T>
): Promise<T> {
  const pending: LedgerEntryInput[] = [];
  try {
    return await work({ context: context ? { ...context, pending } : null });
  } finally {
    await emitLedgerEntries(db, pending);
  }
}
