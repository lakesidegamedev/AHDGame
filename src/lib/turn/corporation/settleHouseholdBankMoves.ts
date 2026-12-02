import type { Db } from "mongodb";
import type { MoneyMove, MoneyMoveLeg, MoneyMoveStatus } from "@/lib/banking/moneyMove";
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
  await input.apply(moves, {
    tolerateRejected: true,
    onApplied: (move) => {
      const leg = householdLeg(move.legs);
      const walletId = leg?.filter?._id;
      const state = typeof walletId === "string" ? input.stateForWallet(walletId) : undefined;
      const rate = leg?.valuation?.localPerAnchor;
      if (!state || !leg || !rate)
        throw new Error(`Missing household deposit basis for ${move.key}`);
      const amount = (leg.kind === "debit" ? leg.amount : -leg.amount) / rate;
      closing[state] = Math.max(0, (closing[state] ?? 0) + amount);
    },
  });
  return closing;
}
