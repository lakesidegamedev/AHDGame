/**
 * Where each state's store-routed household budget went, once the wholesale
 * market has filled the direct orders. The rows add up to the budget.
 */
import type { LegacyChannelSlice } from "./transition";
import type { RetailChannelRow } from "./turn";
import type { StoreGood } from "./types";

export interface HouseholdChannelLedgerRow {
  stateId: string;
  good: StoreGood;
  budget: number;
  /** Paid to stock-holding stores, markup included (pre-tax net revenue). */
  storeSpend: number;
  /** Checkout sales/VAT + excise tax paid on store purchases when taxes are active. */
  taxPaid?: number;
  /** Paid through the retiring legacy pass-through slice during a phase-in; 0 afterwards. */
  legacyStoreSpend: number;
  /** Paid to producers when buying direct (stocked plus any legacy direct fallback). */
  directSpend: number;
  /** Kept because households could not buy it without a store. */
  frictionKept: number;
  /** Kept because the market could not fill the direct or legacy order. */
  shortageKept: number;
  storeUnits: number;
  legacyStoreUnits: number;
  directUnits: number;
}

export function householdChannelLedger(input: {
  channels: readonly RetailChannelRow[];
  /** Units households bought from stores, per `stateId|good`. */
  storeUnits: Readonly<Record<string, number>>;
  /** Share of each direct or legacy order the market filled, per `stateId|good`; 1 when absent. */
  directFill: Readonly<Record<string, number>>;
  /** Optional actual cash debited per `stateId|good` from multi-ask supplier clearing. */
  directCashSpent?: Readonly<Record<string, number>>;
  /** Optional actual physical units received per `stateId|good` from multi-ask supplier clearing. */
  directUnitsBought?: Readonly<Record<string, number>>;
  wholesale: Readonly<Record<StoreGood, number>>;
  /** Optional retiring legacy pass-through rows during a phase-in. */
  legacy?: readonly LegacyChannelSlice[];
}): HouseholdChannelLedgerRow[] {
  const legacyByKey = new Map<string, LegacyChannelSlice>();
  for (const l of input.legacy ?? []) legacyByKey.set(`${l.stateId}|${l.good}`, l);
  return input.channels.map((c) => {
    const key = `${c.stateId}|${c.good}`;
    const price = input.wholesale[c.good];
    const leg = legacyByKey.get(key);
    const totalWholesaleWanted =
      c.directSpendWanted + (leg ? leg.storeWholesaleWanted + leg.directSpendWanted : 0);
    const hasExplicitCash = input.directCashSpent != null && key in input.directCashSpent;
    const cashSpentTotal = hasExplicitCash
      ? Math.min(totalWholesaleWanted, Math.max(0, input.directCashSpent![key] ?? 0))
      : totalWholesaleWanted * Math.min(1, Math.max(0, input.directFill[key] ?? 1));
    const fill =
      totalWholesaleWanted > 0
        ? Math.min(1, Math.max(0, cashSpentTotal / totalWholesaleWanted))
        : Math.min(1, Math.max(0, input.directFill[key] ?? 1));

    const stockedDirect = c.directSpendWanted * fill;
    const legacyWholesaleSpent = leg ? leg.storeWholesaleWanted * fill : 0;
    const legacyMarkupPaid = leg ? leg.storeMarkupWanted * fill : 0;
    const legacyStoreSpend = legacyWholesaleSpent + legacyMarkupPaid;
    const legacyDirect = leg ? leg.directSpendWanted * fill : 0;
    const legacyShortage = (leg?.budget ?? 0) - legacyStoreSpend - legacyDirect;
    const directSpend = stockedDirect + legacyDirect;

    const hasExplicitUnits = input.directUnitsBought != null && key in input.directUnitsBought;
    const totalBoughtUnits = hasExplicitUnits
      ? Math.max(0, input.directUnitsBought![key] ?? 0)
      : price > 0
        ? (directSpend + legacyWholesaleSpent) / price
        : 0;
    const totalWholesaleSpent = directSpend + legacyWholesaleSpent;
    const legacyShareOfWholesale =
      totalWholesaleSpent > 0 ? legacyWholesaleSpent / totalWholesaleSpent : 0;
    const legacyStoreUnits = totalBoughtUnits * legacyShareOfWholesale;
    const directUnits = totalBoughtUnits - legacyStoreUnits;

    return {
      stateId: c.stateId,
      good: c.good,
      budget: c.budget + (leg?.budget ?? 0),
      storeSpend: c.storeSpend,
      ...(c.taxPaid && c.taxPaid > 0 ? { taxPaid: c.taxPaid } : {}),
      legacyStoreSpend,
      directSpend,
      frictionKept: c.frictionKept,
      shortageKept: c.directSpendWanted - stockedDirect + legacyShortage,
      storeUnits: input.storeUnits[key] ?? 0,
      legacyStoreUnits,
      directUnits,
    };
  });
}

export function channelRowReconciles(row: HouseholdChannelLedgerRow): boolean {
  const sum =
    row.storeSpend +
    (row.taxPaid ?? 0) +
    row.legacyStoreSpend +
    row.directSpend +
    row.frictionKept +
    row.shortageKept;
  return Math.abs(sum - row.budget) <= 1e-6 * Math.max(1, row.budget);
}
