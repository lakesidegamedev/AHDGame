import type { Db } from "mongodb";
import type { MoneyMove, MoneyMoveLeg, MoneyMoveStatus } from "@/lib/banking/moneyMove";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { transactionSupportForClient } from "@/lib/db/transactionSupport";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";
import {
  householdBankDepositMoves,
  PRODUCER_ACCOUNTS,
} from "@/lib/market/producerMarket/liveFundingRules";

/** Cap the planned deposit against the wallet after the actual funding has settled. */
export async function quoteFundedHouseholdBankMoves(
  db: Db,
  worldEpoch: string,
  turn: number,
  rows: Parameters<typeof householdBankDepositMoves>[2]
): Promise<MoneyMove[]> {
  const deposits = rows.filter((row) => row.netDepositLocal > 0).map((row) => row.walletId);
  if (!deposits.length) return householdBankDepositMoves(worldEpoch, turn, rows);
  const wallets = await producerEconomyAccountsCollection<{ _id: string; cash: number }>(db)
    .find({ _id: { $in: deposits } }, { projection: { cash: 1 } })
    .toArray();
  const fundedWalletCash = new Map(wallets.map((row) => [row._id, row.cash]));
  return householdBankDepositMoves(
    worldEpoch,
    turn,
    rows.map((row) =>
      row.netDepositLocal > 0
        ? { ...row, walletCashLocal: fundedWalletCash.get(row.walletId) ?? 0 }
        : row
    )
  );
}

function householdLeg(legs: readonly MoneyMoveLeg[]): MoneyMoveLeg | undefined {
  return legs.find((leg) => leg.collection === PRODUCER_ACCOUNTS);
}

/** Keep the same order for each bank and any household/state it shares. */
function independentBankGroups(
  moves: readonly MoneyMove[],
  stateForWallet: (wallet: string) => string | undefined
): MoneyMove[][] | null {
  const groups = new Map<string, MoneyMove[]>();
  const walletBanks = new Map<string, string>();
  const stateBanks = new Map<string, string>();
  for (const move of moves) {
    const banks = move.legs.filter((leg) => leg.collection === "centralBanks");
    const households = move.legs.filter((leg) => leg.collection === PRODUCER_ACCOUNTS);
    if (move.legs.length !== 2 || banks.length !== 1 || households.length !== 1) return null;
    const bank = banks[0].filter?._id;
    const wallet = households[0].filter?._id;
    if (typeof bank !== "string" || typeof wallet !== "string") return null;
    const state = stateForWallet(wallet);
    if (!state) return null;
    if (
      (walletBanks.has(wallet) && walletBanks.get(wallet) !== bank) ||
      (stateBanks.has(state) && stateBanks.get(state) !== bank)
    )
      return null;
    walletBanks.set(wallet, bank);
    stateBanks.set(state, bank);
    const group = groups.get(bank) ?? [];
    group.push(move);
    groups.set(bank, group);
  }
  return [...groups.values()];
}

export async function settleHouseholdBankMoves(
  db: Db,
  input: {
    worldEpoch: string;
    turn: number;
    planned: MoneyMove[];
    opening: Readonly<Record<string, number>> | undefined;
    stateForWallet: (walletId: string) => string | undefined;
    apply: (
      moves: MoneyMove[],
      options: { tolerateRejected: boolean; onApplied: (move: MoneyMove) => void }
    ) => Promise<void>;
    /** Creates the same journaled applier bound to a transaction. */
    applyInTransaction?: (
      db: Db,
      moves: MoneyMove[],
      options: { tolerateRejected: boolean; onApplied: (move: MoneyMove) => void }
    ) => Promise<void>;
  }
): Promise<Record<string, number>> {
  const prefix = `producer-hh-bank:${input.worldEpoch}:${input.turn}:`;
  const journals = await bankMoneyMovesCollection<{
    _id: string;
    kind: string;
    status: MoneyMoveStatus;
    legs: MoneyMoveLeg[];
  }>(db)
    .find(
      { _id: { $gte: prefix, $lt: prefix + "\uFFFF" } },
      { projection: { kind: 1, status: 1, legs: 1 } }
    )
    .toArray();
  const quotedWallets = new Set(journals.map((record) => householdLeg(record.legs)?.filter?._id));
  const moves = [
    ...journals
      .filter(({ status }) => status !== "rejected")
      .map((record) => ({
        key: record._id,
        kind: record.kind,
        turn: input.turn,
        legs: record.legs,
      })),
    ...input.planned.filter((move) => !quotedWallets.has(householdLeg(move.legs)?.filter?._id)),
  ];

  const closing = { ...input.opening };
  const appliedCounts = new Map<MoneyMove, number>();
  const options = {
    tolerateRejected: true,
    onApplied: (move: MoneyMove) => {
      appliedCounts.set(move, (appliedCounts.get(move) ?? 0) + 1);
    },
  };
  const recordClosing = (move: MoneyMove) => {
    const leg = householdLeg(move.legs);
    const walletId = leg?.filter?._id;
    const state = typeof walletId === "string" ? input.stateForWallet(walletId) : undefined;
    const rate = leg?.valuation?.localPerAnchor;
    if (!state || !leg || !rate) throw new Error(`Missing household deposit basis for ${move.key}`);
    const amount = (leg.kind === "debit" ? leg.amount : -leg.amount) / rate;
    closing[state] = Math.max(0, (closing[state] ?? 0) + amount);
  };
  const groups = independentBankGroups(moves, input.stateForWallet);
  const useTransactions =
    !!input.applyInTransaction &&
    !!db.client &&
    !boundSession(db) &&
    !!groups &&
    groups.length > 1 &&
    (await transactionSupportForClient(db.client));
  const applyGroup = async (group: MoneyMove[]) => {
    if (!useTransactions) return input.apply(group, options);
    for (let i = 0; i < group.length; i += 8) {
      // Each attempt builds its own callback list: the driver may retry the
      // transaction body. Only a committed attempt updates the closing book.
      const committed = await withSessionDb(db, async (tx) => {
        const applied: MoneyMove[] = [];
        await input.applyInTransaction!(tx, group.slice(i, i + 8), {
          ...options,
          onApplied: (move) => applied.push(move),
        });
        return applied;
      });
      for (const move of committed) options.onApplied(move);
    }
  };
  if (!groups || groups.length < 2) {
    await input.apply(moves, options);
  } else {
    // Wait for every started batch even on failure; a retry must not race work
    // that was still in flight when the caller received an exception.
    for (let i = 0; i < groups.length; i += 4) {
      const results = await Promise.allSettled(groups.slice(i, i + 4).map(applyGroup));
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    }
  }
  // Bank groups may complete out of order. Apply only confirmed moves in the
  // original sequence, preserving the closing document's key order too.
  for (const move of moves) {
    const count = appliedCounts.get(move) ?? 0;
    if (count === 0) continue;
    recordClosing(move);
    appliedCounts.set(move, count - 1);
  }
  return closing;
}
