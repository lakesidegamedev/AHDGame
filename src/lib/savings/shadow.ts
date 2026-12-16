/**
 * Shadow savings accounts.
 *
 * Accounts are built from the legacy character fields every turn and compared
 * projection by projection against what the world currently believes: each
 * owner's total, each holder's total, each bank's pointer-deposit aggregate,
 * and each central bank's savings stock. A discrepancy marks where the account
 * model and the legacy model would answer a question differently, which is
 * exactly what must be understood before the model becomes true.
 *
 * Shadow mode changes no live behaviour. Discrepancies are counted on banking
 * telemetry, reported on the banking health page, and published as audit
 * events with aggregates only.
 */

import { ObjectId, type Db } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { SavingsAccount } from "@/lib/db/types/savingsAccount";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { FOREX_ACTIVE_CURRENCIES, getCountryIdForCurrency } from "@/lib/constants/currencies";
import { getBankId } from "@/lib/centralBank/helpers";
import { loadBankingPolicy } from "@/lib/banking/policy";
import type { BankingPolicySnapshot, SavingsAccountsMode } from "@/lib/banking/rules/policy";

/** Currencies whose accounts are the book of record under this policy. */
export function readCohort(policy: BankingPolicySnapshot): string[] {
  return policy.savingsAccounts === "authoritative" ? [...policy.savingsReadCurrencies] : [];
}
import { pointerDeposits } from "@/lib/banking/rules/balanceSheet";
import {
  RECONCILE_TOLERANCE,
  accountFromLegacy,
  bankLiabilityProjection,
  centralBankPoolProjection,
  reconcileAccounts,
  type LegacySavingsRow,
  type SavingsAccountSnapshot,
} from "@/lib/savings/rules/accounts";
import { countBankingEvent, timedBankingStage } from "@/lib/banking/telemetry";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { savingsAccountsCollection } from "@/lib/db/repositories/savingsAccounts";
import type { Document } from "mongodb";

export const SAVINGS_ACCOUNTS_COLLECTION = "savingsAccounts";

export interface CurrencyComparison {
  currency: string;
  /** Sum of legacy character savings in the currency. */
  legacyOwnerTotal: number;
  /** Sum of account balances in the currency. */
  accountOwnerTotal: number;
  /** Per bank: the pointer aggregate the charter carries vs the accounts held there. */
  banks: Array<{
    bankId: string;
    charterPointerDeposits: number;
    /** The cash-backed player liability the charter carries (`playerDeposits`). */
    charterPlayerDeposits: number;
    accountLiability: number;
    accounts: number;
    /** Accounts held here minus the pointer aggregate. */
    drift: number;
    /** Accounts held here minus the charter's recorded liability. */
    liabilityDrift: number;
  }>;
  /** Central bank: the stored national savings stock vs the accounts it holds. */
  centralBankStock: number;
  centralBankAccounts: number;
  /** Row-level disagreements between accounts and legacy fields. */
  rowDiscrepancies: number;
  discrepancies: number;
}

export interface SavingsComparison {
  turn: number;
  currencies: CurrencyComparison[];
  totalDiscrepancies: number;
}

export interface SavingsShadowResult {
  mode: SavingsAccountsMode;
  accountsRefreshed: number;
  comparison: SavingsComparison;
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Every legacy savings row across the active currencies. */
export async function loadLegacySavingsRows(db: Db): Promise<LegacySavingsRow[]> {
  const filter = {
    $or: FOREX_ACTIVE_CURRENCIES.flatMap((c) => [
      { [`currencyBalances.savings.${c}`]: { $exists: true } },
      { [`savingsAccountsOpened.${c}`]: true },
    ]),
  };
  const characters = await charactersCollection(db)
    .find(filter)
    .project<Pick<Character, "_id" | "currencyBalances" | "savingsAccountsOpened">>({
      currencyBalances: 1,
      savingsAccountsOpened: 1,
    })
    .toArray();
  const rows: LegacySavingsRow[] = [];
  for (const character of characters) {
    const balances: Partial<NonNullable<Character["currencyBalances"]>> =
      character.currencyBalances ?? {};
    for (const currency of FOREX_ACTIVE_CURRENCIES) {
      const savings = balances.savings?.[currency];
      const opened = character.savingsAccountsOpened?.[currency] === true;
      if (savings === undefined && !opened) continue;
      rows.push({
        ownerId: character._id.toString(),
        currency,
        savings: finite(savings),
        savingsHolder: balances.savingsHolder?.[currency] ?? null,
        pendingSavingsInterest: finite(balances.pendingSavingsInterest?.[currency]),
        interestEarned: finite(balances.interestEarned?.[currency]),
        opened,
      });
    }
  }
  return rows;
}

function toSnapshot(doc: SavingsAccount): SavingsAccountSnapshot {
  return {
    id: doc._id.toString(),
    ownerType: doc.ownerType,
    ownerId: doc.ownerId.toString(),
    currency: doc.currency,
    balance: finite(doc.balance),
    holder: doc.holder,
    status: doc.status,
    version: finite(doc.version),
    accruedInterest: finite(doc.accruedInterest),
    interestEarned: finite(doc.interestEarned),
    lastSettlementKey: doc.lastSettlementKey,
    lastSettledTurn: doc.lastSettledTurn,
    openedTurn: finite(doc.openedTurn),
  };
}

/**
 * Materialize shadow accounts from the legacy rows. Idempotent: an existing
 * account is overwritten with the legacy values (the legacy fields are the
 * authority in shadow mode); a missing one is created. Accounts that are
 * authoritative for their currency are left alone.
 */
export async function refreshShadowAccounts(
  db: Db,
  turn: number,
  rows: LegacySavingsRow[],
  authoritativeCurrencies: ReadonlySet<string>
): Promise<number> {
  const now = new Date();
  const ops = rows
    .filter((row) => !authoritativeCurrencies.has(row.currency))
    .map((row) => {
      const built = accountFromLegacy(row, "character", turn, "");
      return {
        updateOne: {
          filter: {
            ownerType: "character",
            ownerId: new ObjectId(row.ownerId),
            currency: row.currency,
          },
          update: {
            $set: {
              balance: built.balance,
              holder: built.holder,
              status: built.status,
              accruedInterest: built.accruedInterest,
              interestEarned: built.interestEarned,
              updatedAt: now,
            },
            $setOnInsert: {
              ownerType: "character",
              ownerId: new ObjectId(row.ownerId),
              currency: row.currency,
              version: 0,
              openedTurn: turn,
              migratedFromLegacyAt: now,
              createdAt: now,
            },
          },
          upsert: true,
        },
      };
    });
  if (ops.length === 0) return 0;
  await savingsAccountsCollection<Document>(db).bulkWrite(ops, { ordered: false });
  return ops.length;
}

/** Compare every projection for every currency. Pure over the loaded data. */
export function compareSavingsProjections(input: {
  turn: number;
  rows: LegacySavingsRow[];
  accounts: SavingsAccountSnapshot[];
  charters: Array<{
    bankId: string;
    currency: string;
    totalDeposits: number;
    npcDeposits: number;
    playerDeposits?: number;
  }>;
  centralBankStock: Map<string, number>;
  /**
   * Currencies whose accounts are the book of record. For these the charter's
   * recorded liability must match the accounts held there, and a drift is a
   * discrepancy; for the rest the liability is not yet maintained and only the
   * pointer aggregate is compared.
   */
  authoritativeCurrencies?: Iterable<string>;
}): SavingsComparison {
  const authoritative = new Set(input.authoritativeCurrencies ?? []);
  const currencies = new Set<string>([
    ...input.rows.map((r) => r.currency),
    ...input.accounts.map((a) => a.currency),
  ]);
  const out: CurrencyComparison[] = [];
  let total = 0;
  for (const currency of [...currencies].sort()) {
    const rows = input.rows.filter((r) => r.currency === currency);
    const accounts = input.accounts.filter((a) => a.currency === currency);
    const rowDiscrepancies = reconcileAccounts(accounts, rows).length;
    const legacyOwnerTotal = rows.reduce((s, r) => s + Math.max(0, finite(r.savings)), 0);
    const accountOwnerTotal = accounts.reduce((s, a) => s + Math.max(0, a.balance), 0);
    const liabilities = bankLiabilityProjection(accounts, currency);
    const banks = input.charters
      .filter((c) => c.currency === currency)
      .map((c) => {
        const held = liabilities.get(c.bankId) ?? { balance: 0, accounts: 0 };
        const pointer = pointerDeposits({
          totalDeposits: c.totalDeposits,
          npcDeposits: c.npcDeposits,
        });
        const recorded = Math.max(0, finite(c.playerDeposits));
        return {
          bankId: c.bankId,
          charterPointerDeposits: pointer,
          charterPlayerDeposits: recorded,
          accountLiability: held.balance,
          accounts: held.accounts,
          drift: held.balance - pointer,
          liabilityDrift: held.balance - recorded,
        };
      });
    const pool = centralBankPoolProjection(accounts).get(currency) ?? 0;
    const stock = input.centralBankStock.get(currency) ?? 0;
    let discrepancies = rowDiscrepancies;
    if (Math.abs(legacyOwnerTotal - accountOwnerTotal) > RECONCILE_TOLERANCE) discrepancies += 1;
    // Inside the cohort the charter's recorded liability is the line that must
    // agree with the accounts; the pointer aggregate is a per-turn derived
    // figure there and lags every holder change until the next banking pass.
    // Outside it the pointer aggregate is all the charter carries.
    for (const bank of banks) {
      const drift = authoritative.has(currency) ? bank.liabilityDrift : bank.drift;
      if (Math.abs(drift) > RECONCILE_TOLERANCE) discrepancies += 1;
    }
    // The stored national savings stock is written once per turn by the
    // interest pass and lags one turn; a mismatch here is reported but
    // deliberately not counted, because the stock is not a liability anyone
    // settles against.
    total += discrepancies;
    out.push({
      currency,
      legacyOwnerTotal,
      accountOwnerTotal,
      banks,
      centralBankStock: stock,
      centralBankAccounts: pool,
      rowDiscrepancies,
      discrepancies,
    });
  }
  return { turn: input.turn, currencies: out, totalDiscrepancies: total };
}

/** Load everything the comparison needs and run it. */
export async function buildSavingsComparison(
  db: Db,
  turn: number,
  options: { authoritativeCurrencies?: Iterable<string> } = {}
): Promise<SavingsComparison> {
  const [rows, accountDocs, charters, banks] = await Promise.all([
    loadLegacySavingsRows(db),
    savingsAccountsCollection<SavingsAccount>(db).find({ ownerType: "character" }).toArray(),
    corporationsCollection(db)
      .find({ "bankCharter.status": "active" })
      .project<Pick<Corporation, "_id" | "bankCharter">>({ bankCharter: 1 })
      .toArray(),
    centralBanksCollection(db)
      .find({})
      .project<Pick<CentralBank, "_id" | "nationalSavingsBalance">>({ nationalSavingsBalance: 1 })
      .toArray(),
  ]);
  const stockByBankId = new Map(
    banks.map((b) => [String(b._id), finite(b.nationalSavingsBalance)])
  );
  const centralBankStock = new Map<string, number>();
  for (const currency of FOREX_ACTIVE_CURRENCIES) {
    const bankId = getBankId(getCountryIdForCurrency(currency as CurrencyCode));
    centralBankStock.set(currency, stockByBankId.get(bankId) ?? 0);
  }
  return compareSavingsProjections({
    turn,
    rows,
    accounts: accountDocs.map(toSnapshot),
    charters: charters
      .filter((c) => c.bankCharter)
      .map((c) => ({
        bankId: c._id.toString(),
        currency: c.bankCharter!.currency,
        totalDeposits: finite(c.bankCharter!.totalDeposits),
        npcDeposits: finite(c.bankCharter!.npcDeposits),
        playerDeposits: finite(c.bankCharter!.playerDeposits),
      })),
    centralBankStock,
    authoritativeCurrencies: options.authoritativeCurrencies,
  });
}

/**
 * The shadow phase. Refreshes accounts from legacy in shadow mode, compares in
 * shadow and authoritative modes, and is a no-op when the rollout is off.
 */
export async function processSavingsShadowTurn(db: Db, turn: number): Promise<SavingsShadowResult> {
  const policy = await loadBankingPolicy(db);
  const empty: SavingsShadowResult = {
    mode: policy.savingsAccounts,
    accountsRefreshed: 0,
    comparison: { turn, currencies: [], totalDiscrepancies: 0 },
  };
  if (policy.savingsAccounts === "off") return empty;

  return timedBankingStage(db, turn, "shadowCompare", async () => {
    let accountsRefreshed = 0;
    if (policy.savingsAccounts === "shadow") {
      const rows = await loadLegacySavingsRows(db);
      accountsRefreshed = await refreshShadowAccounts(db, turn, rows, new Set());
    }
    const comparison = await buildSavingsComparison(db, turn, {
      authoritativeCurrencies: readCohort(policy),
    });
    if (comparison.totalDiscrepancies > 0) {
      countBankingEvent(db, turn, "unreconciledProjections", comparison.totalDiscrepancies);
    }
    for (const currency of comparison.currencies) {
      emitBankingAuditEvent({
        kind: "account.holder_changed",
        command: "savings.shadow.compare",
        turn,
        outcome: currency.discrepancies > 0 ? "rejected" : "ok",
        ...(currency.discrepancies > 0
          ? { reason: `${currency.discrepancies} projection discrepancies` }
          : {}),
        currency: currency.currency,
        subjectType: "currency",
        subjectId: currency.currency,
        meta: {
          mode: policy.savingsAccounts,
          legacyOwnerTotal: currency.legacyOwnerTotal,
          accountOwnerTotal: currency.accountOwnerTotal,
          banks: currency.banks.length,
          bankDrift: currency.banks.reduce((s, b) => s + Math.abs(b.drift), 0),
          rowDiscrepancies: currency.rowDiscrepancies,
        },
      });
    }
    return { mode: policy.savingsAccounts, accountsRefreshed, comparison };
  });
}
