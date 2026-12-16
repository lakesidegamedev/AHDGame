import type { Db } from "mongodb";
import type { MoneyMove, MoneyMoveLeg, MoneyMoveStatus } from "@/lib/banking/moneyMove";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";
import {
  householdBankDepositMoves,
  PRODUCER_ACCOUNTS,
} from "@/lib/market/producerMarket/liveFundingRules";
import { parseHouseholdWalletStateId } from "./producerWallets";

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
      options: {
        tolerateRejected: boolean;
        onApplied: (move: MoneyMove) => void;
        householdBankBatchWorldEpoch?: string;
      }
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
  const activeJournals = journals.filter(({ status }) => status !== "rejected");
  const quotedWallets = new Set(
    activeJournals.flatMap((record) =>
      record.legs
        .filter((leg) => leg.collection === PRODUCER_ACCOUNTS)
        .map((leg) => leg.filter?._id)
    )
  );
  const replay = activeJournals.map((record) => ({
    key: record._id,
    kind: record.kind,
    turn: input.turn,
    legs: record.legs,
  }));
  const fresh = input.planned.filter(
    (move) => !quotedWallets.has(householdLeg(move.legs)?.filter?._id)
  );

  const closing = { ...input.opening };
  const onApplied = (move: MoneyMove) => {
    for (const leg of move.legs.filter((row) => row.collection === PRODUCER_ACCOUNTS)) {
      const walletId = leg?.filter?._id;
      const state =
        typeof walletId === "string"
          ? (input.stateForWallet(walletId) ??
            parseHouseholdWalletStateId(walletId, input.worldEpoch))
          : undefined;
      const rate = leg?.valuation?.localPerAnchor;
      if (!state || !leg || !rate)
        throw new Error(`Missing household deposit basis for ${move.key}`);
      const amount = (leg.kind === "debit" ? leg.amount : -leg.amount) / rate;
      closing[state] = Math.max(0, (closing[state] ?? 0) + amount);
    }
  };
  if (replay.length) await input.apply(replay, { tolerateRejected: true, onApplied });
  if (fresh.length)
    await input.apply(fresh, {
      tolerateRejected: true,
      onApplied,
      householdBankBatchWorldEpoch: input.worldEpoch,
    });
  return closing;
}
