import type { BillWhip } from "@/lib/db/types/billWhip";
import type { Bill } from "@/lib/db/types/legislation";

type BillWhipPhase = Pick<Bill, "status" | "overrideVotingStartedAt" | "lastChamberBounceAt">;
type DatedBillWhip = Pick<BillWhip, "createdAt">;

/**
 * Bills reuse one billWhips target across passage, bicameral bounce-back, and
 * veto-override ballots. Return the start of the current phase when prior rows
 * must not carry over.
 */
export function getBillWhipWindowStart(bill: BillWhipPhase): Date | undefined {
  if (bill.status === "veto_override") return bill.overrideVotingStartedAt;
  if ((bill.status === "active" || bill.status === "active_other") && bill.lastChamberBounceAt) {
    return bill.lastChamberBounceAt;
  }
  return undefined;
}

/**
 * Physical cleanup is best-effort because the veto status transition cannot be
 * transacted on every deployment. Readers therefore also reject passage whips
 * that predate the current override ballot.
 */
export function isBillWhipInCurrentPhase(bill: BillWhipPhase, whip: DatedBillWhip): boolean {
  const windowStart = getBillWhipWindowStart(bill);
  return !windowStart || whip.createdAt >= windowStart;
}
