import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCore";
import { getBankId } from "@/lib/centralBank/helpers";
import { quoteFundedHouseholdBankMoves } from "./settleHouseholdBankMoves";

export function startHouseholdBankQuote(
  db: Db,
  {
    worldEpoch,
    turn,
    transfers,
    centralBankCashLocalById,
    rateOf,
    changingWalletIds,
  }: {
    worldEpoch: string;
    turn: number;
    transfers: () => readonly {
      walletId: string;
      stateId: string;
      countryId: string;
      currencyCode: string;
      netDepositAnchor: number;
    }[];
    centralBankCashLocalById: ReadonlyMap<string, number>;
    rateOf: (currencyCode: string) => number;
    changingWalletIds?: Promise<ReadonlySet<unknown> | undefined>;
  }
) {
  const rows = () =>
    transfers().flatMap((transfer) => {
      if (!transfer.currencyCode || String(transfer.currencyCode).trim() === "") {
        throw new Error(`Missing currency code for bank quote wallet ${transfer.walletId}`);
      }
      const rate = rateOf(transfer.currencyCode);
      if (!Number.isFinite(rate) || rate <= 0) {
        throw new Error(`Invalid FX rate for bank quote currency ${transfer.currencyCode}`);
      }
      const centralBankId = getBankId(transfer.countryId as CountryId);
      const centralBankCashLocal = centralBankCashLocalById.get(centralBankId);
      if (centralBankCashLocal === undefined) return [];
      return [
        {
          walletId: transfer.walletId,
          stateId: transfer.stateId,
          centralBankId,
          centralBankCashLocal,
          currencyCode: transfer.currencyCode,
          localPerAnchor: rate,
          netDepositLocal: transfer.netDepositAnchor * rate,
        },
      ];
    });
  const quote = (batch: ReturnType<typeof rows>) =>
    quoteFundedHouseholdBankMoves(db, worldEpoch, turn, batch);
  const prefetched = changingWalletIds?.then(async (walletIds) => {
    if (!walletIds) return undefined;
    const all = rows();
    const needsClosingCash = (row: (typeof all)[number]) =>
      row.netDepositLocal > 0 && walletIds.has(row.walletId);
    const stable = all.filter((row) => !needsClosingCash(row));
    if (!stable.length) return undefined;
    const changing = all.filter(needsClosingCash);
    // Keep the original application order when deposits share a bank.
    const order = new Map(
      all.map((row, index) => {
        const direction = row.netDepositLocal > 0 ? "deposit" : "withdraw";
        return [`producer-hh-bank:${worldEpoch}:${turn}:${row.walletId}:${direction}`, index];
      })
    );
    return { stable: await quote(stable), changing, order };
  });
  void prefetched?.catch(() => {});

  // A deposit must be capped against actual credited cash when funding touches its wallet.
  return async () => {
    const read = await prefetched;
    if (!read) return quote(rows());
    if (!read.changing.length) return read.stable;
    const closing = await quote(read.changing);
    return [...read.stable, ...closing].sort(
      (left, right) => read.order.get(left.key)! - read.order.get(right.key)!
    );
  };
}
