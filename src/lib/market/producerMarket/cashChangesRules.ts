import type { MarketAccount } from "./rules";

export interface ProducerCashChange {
  accountId: string;
  change: number;
}

export interface ProducerCashOverdraw {
  accountId: string;
  openingLocal: number;
  debitLocal: number;
  currency: string;
}

/** One or more participants would be debited past what they could spend. */
export class ProducerCashOverdrawError extends Error {
  constructor(readonly overdrawn: readonly ProducerCashOverdraw[]) {
    super(
      `Producer cash overdraws its opening balance: ${overdrawn
        .slice(0, 5)
        .map(
          (o) =>
            `${o.accountId} debit ${o.debitLocal} ${o.currency} against opening ${o.openingLocal}`
        )
        .join("; ")}${overdrawn.length > 5 ? ` (+${overdrawn.length - 5} more)` : ""}`
    );
    this.name = "ProducerCashOverdrawError";
  }
}

/** Cash movements retain their precision independently of unspent balances. */
export class ProducerCashChanges {
  private readonly totals = new Map<string, { sum: number; correction: number }>();

  constructor(accountIds: Iterable<string>, opening?: readonly ProducerCashChange[]) {
    for (const id of accountIds) {
      if (!id || this.totals.has(id)) throw new Error("Invalid producer cash change account");
      this.totals.set(id, { sum: 0, correction: 0 });
    }
    if (opening) {
      const changes = producerCashChangeMap(opening);
      if (changes.size !== this.totals.size)
        throw new Error("Missing producer cash change witness");
      for (const row of changes) this.add(...row);
    }
  }

  add(accountId: string, change: number): void {
    const total = this.totals.get(accountId);
    if (!total || !Number.isFinite(change)) throw new Error("Invalid producer cash change");
    const next = total.sum + change;
    total.correction +=
      Math.abs(total.sum) >= Math.abs(change)
        ? total.sum - next + change
        : change - next + total.sum;
    total.sum = next;
    if (!Number.isFinite(next) || !Number.isFinite(total.correction))
      throw new Error("Producer cash change overflow");
  }

  transfer(from: string, to: string, amount: number): void {
    if (!Number.isFinite(amount) || amount < 0) throw new Error("Invalid producer cash transfer");
    this.add(from, -amount);
    this.add(to, amount);
  }

  /** Net accumulated cash change (in anchor units) recorded so far for `accountId`. */
  changeFor(accountId: string): number {
    const total = this.totals.get(accountId);
    return total ? total.sum + total.correction : 0;
  }

  rows(): ProducerCashChange[] {
    return [...this.totals]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([accountId, total]) => ({ accountId, change: total.sum + total.correction }));
  }
}

export function producerCashChangeMap(changes: readonly ProducerCashChange[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of changes) {
    if (!row.accountId || out.has(row.accountId) || !Number.isFinite(row.change))
      throw new Error("Invalid producer cash change witness");
    out.set(row.accountId, row.change);
  }
  return out;
}

export function closingProducerCash(
  opening: readonly MarketAccount[],
  changes: readonly ProducerCashChange[],
  reported?: readonly MarketAccount[]
): MarketAccount[] {
  const byId = producerCashChangeMap(changes);
  const prior = reported ? new Map(reported.map((account) => [account.id, account.cash])) : null;
  const openingCash = new Map(opening.map((account) => [account.id, account.cash]));
  if (
    byId.size !== opening.length ||
    openingCash.size !== opening.length ||
    opening.some((account) => !account.id || !Number.isFinite(account.cash) || account.cash < 0) ||
    (reported && (reported.length !== opening.length || prior!.size !== opening.length))
  )
    throw new Error("Missing or invalid producer cash change witness");
  let net = 0;
  let gross = 0;
  for (const change of byId.values()) {
    net += change;
    gross += Math.abs(change);
  }
  if (
    !Number.isFinite(net) ||
    !Number.isFinite(gross) ||
    Math.abs(net) > Math.max(1e-7, gross * 1e-12)
  )
    throw new Error("Producer cash does not conserve value");
  const overdrawn: ProducerCashOverdraw[] = [];
  const nextAccounts = (reported ?? opening).map((account) => {
    const change = byId.get(account.id);
    if (change == null) throw new Error("Missing producer cash change witness");
    const openingBalance = openingCash.get(account.id)!;
    const cash = openingBalance + change;
    if (!Number.isFinite(cash) || cash < -producerCashOverdrawTolerance(openingBalance)) {
      overdrawn.push({
        accountId: account.id,
        openingLocal: openingBalance,
        debitLocal: Math.max(0, -change),
        currency: "anchor",
      });
    }
    const previous = prior?.get(account.id);
    // Keep byte-stable snapshots when they agree at the absolute settlement precision.
    return {
      id: account.id,
      cash: Math.max(0, previous != null && Math.abs(previous - cash) <= 1e-7 ? previous : cash),
    };
  });
  if (overdrawn.length > 0) throw new ProducerCashOverdrawError(overdrawn);
  return nextAccounts;
}

/**
 * Rounding drift allowed between the summed cash change and the closing
 * snapshot. A turn's change is the sum of many receipt legs, so float error
 * grows with the leg count: on a 42M balance it reached 1.1e-7 and stopped
 * the turn. The floor is a hundredth of a cent, far below any real
 * mismatch; very large balances still get two units in the last place.
 */
export const PRODUCER_CASH_SNAPSHOT_MIN_TOLERANCE = 1e-4;

export function producerCashSnapshotTolerance(a: number, b: number): number {
  const magnitude = Math.max(Math.abs(a), Math.abs(b));
  return Math.max(
    PRODUCER_CASH_SNAPSHOT_MIN_TOLERANCE,
    magnitude > 0 ? 2 ** (Math.floor(Math.log2(magnitude)) - 51) : 0
  );
}

/**
 * How far past its opening balance rounding alone may take an account that
 * spends everything. Grows with the balance, like the error it allows for: a
 * 4.3M balance once came out 2.4e-6 over, which kept that company out of buying
 * for a turn and cleared the whole market twice.
 */
export function producerCashOverdrawTolerance(opening: number): number {
  return Math.min(
    PRODUCER_CASH_SNAPSHOT_MIN_TOLERANCE,
    Math.max(1e-7, Math.max(0, opening) * 1e-11)
  );
}

export interface ProducerCashReconcile {
  ok: boolean;
  openingTotal: number;
  closingTotal: number;
  drift: number;
  allowed: number;
  unmatchedOpening: number;
  unmatchedClosing: number;
  duplicateClosing: number;
  message: string;
}

/**
 * Reconciles the summed closing accounts against the opening cash snapshot.
 * Each account's closing balance is already held to its own cash change within
 * `producerCashSnapshotTolerance`, so the summed snapshot may drift by the sum
 * of those per-account tolerances. A single total bound (1e-7 or a trillionth
 * of the total) is tighter than that per-account rule and stops a turn whose
 * accounts are each inside tolerance. An account present on one side only, a
 * duplicate closing account, or a non-finite total, is a structural fault
 * rather than float drift.
 */
export function reconcileProducerCash(
  opening: ReadonlyMap<string, number>,
  closing: readonly { id: string; cash: number }[]
): ProducerCashReconcile {
  let openingTotal = 0;
  for (const value of opening.values()) openingTotal += value;
  let closingTotal = 0;
  let allowed = 0;
  let unmatchedClosing = 0;
  let duplicateClosing = 0;
  const seenClosing = new Set<string>();
  for (const account of closing) {
    closingTotal += account.cash;
    if (seenClosing.has(account.id)) {
      duplicateClosing++;
      continue;
    }
    seenClosing.add(account.id);
    const open = opening.get(account.id);
    if (open === undefined) {
      unmatchedClosing++;
      continue;
    }
    allowed += producerCashSnapshotTolerance(open, account.cash);
  }
  const unmatchedOpening = opening.size - (seenClosing.size - unmatchedClosing);
  const drift = closingTotal - openingTotal;
  const relativeAllowed = Math.max(1e-7, Math.abs(openingTotal) * 1e-12);
  const allowedTotal = Math.max(relativeAllowed, allowed);
  const ok =
    unmatchedOpening === 0 &&
    unmatchedClosing === 0 &&
    duplicateClosing === 0 &&
    Number.isFinite(openingTotal) &&
    Number.isFinite(closingTotal) &&
    Math.abs(drift) <= allowedTotal;
  const notes: string[] = [];
  if (unmatchedOpening > 0)
    notes.push(`${unmatchedOpening} opening accounts missing from the closing snapshot`);
  if (unmatchedClosing > 0)
    notes.push(`${unmatchedClosing} closing accounts missing from the opening snapshot`);
  if (duplicateClosing > 0)
    notes.push(`${duplicateClosing} duplicate accounts in the closing snapshot`);
  const message =
    `opening ${openingTotal} closing ${closingTotal} drift ${drift} over ` +
    `${closing.length} accounts (allowed ${allowedTotal}` +
    `${notes.length === 0 ? "" : `, ${notes.join(", ")}`})`;
  return {
    ok,
    openingTotal,
    closingTotal,
    drift,
    allowed: allowedTotal,
    unmatchedOpening,
    unmatchedClosing,
    duplicateClosing,
    message,
  };
}
