/** One closed, valued cash transfer for a frozen producer settlement. */
import { oid, type BankingTransition, type TransitionLeg } from "@/lib/banking/rules/boundary";
import { isHexObjectIdString } from "@/lib/utils/objectIdHex";
import type { MarketAccount } from "./rules";
import {
  producerCashChangeMap,
  producerCashSnapshotTolerance,
  type ProducerCashChange,
} from "./cashChangesRules";

export type ProducerCashBinding = {
  accountId: string;
  currency: string;
  localPerAnchor: number;
  /** Exact stored before-image, avoiding an FX round-trip in the write guard. */
  openingCashLocal: number;
} & (
  | { kind: "corporation"; corporationId: string; deferCredit?: boolean }
  | { kind: "operatingReserve"; corporationId: string }
  | { kind: "economyAccount"; economyAccountId: string }
);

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

/**
 * Participants settle their net cash change once, after all prices and deliveries
 * are frozen. No receipt can target a bank vault, deposit balance or loan asset.
 * Product revenues and input costs remain itemized in the producer receipts.
 */
export function producerCashTransition(input: {
  worldEpoch: string;
  turn: number;
  opening: readonly MarketAccount[];
  closing: readonly MarketAccount[];
  cashChanges?: readonly ProducerCashChange[];
  bindings: readonly ProducerCashBinding[];
  /** Content hash of the complete immutable production and trade receipt. */
  receiptDigest: string;
}): BankingTransition {
  if (!input.worldEpoch || !Number.isSafeInteger(input.turn) || input.turn < 0)
    throw new Error("Missing producer settlement identity");
  if (!/^[a-f0-9]{64}$/.test(input.receiptDigest)) throw new Error("Missing frozen receipt digest");
  const rows = (accounts: readonly MarketAccount[]) => {
    const result = new Map<string, number>();
    for (const a of accounts) {
      if (!a.id || result.has(a.id) || !Number.isFinite(a.cash) || a.cash < 0)
        throw new Error("Invalid producer cash snapshot");
      result.set(a.id, a.cash);
    }
    return result;
  };
  const opening = rows(input.opening);
  const closing = rows(input.closing);
  if (opening.size !== closing.size || [...opening.keys()].some((id) => !closing.has(id)))
    throw new Error("Producer participants changed during settlement");
  const changes = input.cashChanges ? producerCashChangeMap(input.cashChanges) : null;
  const overdrawnByChange = new Set<string>();
  if (changes) {
    if (changes.size !== opening.size || [...changes.keys()].some((id) => !opening.has(id)))
      throw new Error("Producer cash change participants differ from the snapshots");
    for (const [id, cash] of opening) {
      const expected = cash + changes.get(id)!;
      if (!Number.isFinite(expected))
        throw new Error(`Producer cash changes differ from the closing snapshot (account ${id})`);
      // Spending past the opening balance is an overdraw, reported with the
      // account so the caller can keep it out of buying and clear again.
      if (expected < -1e-7) {
        overdrawnByChange.add(id);
        continue;
      }
      if (
        Math.abs(Math.max(0, expected) - closing.get(id)!) >
        producerCashSnapshotTolerance(expected, closing.get(id)!)
      )
        throw new Error(
          `Producer cash changes differ from the closing snapshot (account ${id}: opening ${cash}, change ${changes.get(id)}, closing ${closing.get(id)})`
        );
    }
  }
  const bindings = new Map<string, ProducerCashBinding>();
  const targets = new Set<string>();
  const rates = new Map<string, number>();
  for (const binding of input.bindings) {
    if (bindings.has(binding.accountId) || !opening.has(binding.accountId))
      throw new Error("Duplicate or unknown producer cash binding");
    if (
      !binding.currency ||
      !Number.isFinite(binding.localPerAnchor) ||
      binding.localPerAnchor <= 0
    )
      throw new Error("Invalid frozen producer currency rate");
    const priorRate = rates.get(binding.currency);
    if (priorRate != null && priorRate !== binding.localPerAnchor)
      throw new Error("Inconsistent producer currency rate");
    rates.set(binding.currency, binding.localPerAnchor);
    const spendable = Math.max(0, binding.openingCashLocal / binding.localPerAnchor);
    if (
      !Number.isFinite(binding.openingCashLocal) ||
      Math.abs(spendable - opening.get(binding.accountId)!) > Math.max(1e-7, spendable * 1e-12)
    )
      throw new Error("Producer cash binding differs from the opening snapshot");
    const target =
      binding.kind === "economyAccount"
        ? `producerEconomyAccounts:${binding.economyAccountId}`
        : `${binding.kind}:${binding.corporationId}`;
    if (targets.has(target)) throw new Error("Two operating accounts target the same cash");
    if (binding.kind !== "economyAccount" && !isHexObjectIdString(binding.corporationId))
      throw new Error("Invalid producer corporation identity");
    if (binding.kind === "economyAccount" && !binding.economyAccountId)
      throw new Error("Invalid economy account identity");
    targets.add(target);
    bindings.set(binding.accountId, binding);
  }
  if (bindings.size !== opening.size) throw new Error("Missing operating cash binding");
  let net = 0;
  let gross = 0;
  const legs: TransitionLeg[] = [];
  const overdrawn: ProducerCashOverdraw[] = [];
  for (const [id, cash] of [...opening].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const change = changes?.get(id) ?? closing.get(id)! - cash;
    net += change;
    gross += Math.abs(change);
    if (change === 0) continue;
    const binding = bindings.get(id)!;
    if (binding.kind === "operatingReserve" && change > 0) {
      throw new Error("Producer settlement cannot fund a protected reserve");
    }
    let amount = Math.abs(change) * binding.localPerAnchor;
    if (!Number.isFinite(amount)) throw new Error("Non-finite native producer cash transfer");
    if (overdrawnByChange.has(id)) {
      overdrawn.push({
        accountId: id,
        openingLocal: binding.openingCashLocal,
        debitLocal: amount,
        currency: binding.currency,
      });
      continue;
    }
    // Spending every unit converts anchor back to local and can overshoot the
    // stored balance by float noise, which the write's overdraft guard refuses.
    // A company already below zero has nothing to spend: the market gave it no
    // budget, so a debit there is pro-rata dust. Measure against what it could
    // spend and drop dust, or one negative balance stops every turn.
    const spendableLocal = Math.max(0, binding.openingCashLocal);
    if (change < 0 && amount > spendableLocal) {
      const dust = Math.max(1e-7, 1e-7 * binding.localPerAnchor, spendableLocal * 1e-12);
      if (amount - spendableLocal > dust) {
        overdrawn.push({
          accountId: id,
          openingLocal: binding.openingCashLocal,
          debitLocal: amount,
          currency: binding.currency,
        });
        continue;
      }
      amount = spendableLocal;
      if (!(amount > 0)) continue;
    }
    const path =
      binding.kind === "economyAccount"
        ? "cash"
        : binding.kind === "operatingReserve"
          ? "operatingReserveBalance"
          : change > 0 && binding.deferCredit
            ? "pendingOperatingCash"
            : "liquidCapital";
    legs.push({
      kind: change < 0 ? "debit" : "credit",
      amount,
      valuation: { currencyCode: binding.currency, localPerAnchor: binding.localPerAnchor },
      collection: binding.kind === "economyAccount" ? "producerEconomyAccounts" : "corporations",
      filter:
        binding.kind !== "economyAccount"
          ? {
              _id: oid(binding.corporationId),
              "producerPayables.worldEpoch": input.worldEpoch,
              liquidCurrencyCode: binding.currency,
              // A player can spend or receive company cash between the opening
              // read and this write (a spin-off, a purchase). The leg moves the
              // turn's change, so it only needs the balance to cover a debit;
              // pinning the opening balance would refuse the frozen turn on
              // every retry and stop the world.
              ...(change < 0 ? { [path]: { $gte: amount } } : {}),
            }
          : {
              _id: binding.economyAccountId,
              worldEpoch: input.worldEpoch,
              currency: binding.currency,
              cash: binding.openingCashLocal,
            },
      path,
      note: `Producer operating settlement ${id}`,
    });
  }
  if (overdrawn.length > 0) throw new ProducerCashOverdrawError(overdrawn);
  legs.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "debit" ? -1 : 1;
    const ca = a.collection ?? "";
    const cb = b.collection ?? "";
    if (ca !== cb) return ca < cb ? -1 : 1;
    return (
      Number(a.path === "operatingReserveBalance") - Number(b.path === "operatingReserveBalance")
    );
  });
  if (
    !Number.isFinite(net) ||
    !Number.isFinite(gross) ||
    Math.abs(net) > Math.max(1e-7, gross * 1e-12)
  )
    throw new Error("Producer cash does not conserve value");
  return {
    key: `producer-economy:${input.worldEpoch}:${input.turn}`,
    kind: "producer-economy",
    turn: input.turn,
    currency: "ANCHOR",
    legs,
    batchIndependentDebits: true,
    projections: [],
    event: {
      kind: "monetary.executed",
      command: "producer.settle",
      meta: { worldEpoch: input.worldEpoch, receiptDigest: input.receiptDigest },
    },
  };
}
