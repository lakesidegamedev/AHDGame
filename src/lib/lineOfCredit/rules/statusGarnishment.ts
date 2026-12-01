import type { LocLedgerEntry, LocGarnishmentSource } from "@/lib/db/types/locLedger";

/** Each source event is repeated on its currency rows, so count its total once. */
export function sumSettledGarnishment(rows: readonly Pick<LocLedgerEntry, "meta">[]): number {
  const bySource = new Map<LocGarnishmentSource, number>();
  for (const row of rows) {
    const source = row.meta?.garnishmentSource;
    if (source !== "ceo_dividend" && source !== "bond_coupon") continue;
    const amount = row.meta?.garnishedInternal ?? row.meta?.incomeInternalApplied;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) continue;
    bySource.set(source, Math.max(bySource.get(source) ?? 0, amount));
  }
  return [...bySource.values()].reduce((sum, amount) => sum + amount, 0);
}
