import type { CaseAxis } from "@/lib/courts/benchTally";

/** Turns between challenges brought by NPP governors, across the whole country. */
export const NPP_CHALLENGE_COOLDOWN_TURNS = 24;
/** Party position times order lean needed before a governor goes to court. */
const NPP_CHALLENGE_MIN_OPPOSITION = 1;

export interface ChallengeableOrder {
  orderId: string;
  stateId: string;
  issuerParty: string | null;
  axis: CaseAxis;
  targetLean: number;
}

export interface NppGovernor {
  nppId: string;
  stateId: string;
  party: string;
}

export type PartyPositions = ReadonlyMap<string, { economic: number; social: number }>;

/**
 * The order an NPP governor would take to the Supreme Court, and who files: a
 * governor of another state whose party stands furthest against the order.
 */
export function chooseNppChallenge(
  orders: readonly ChallengeableOrder[],
  governors: readonly NppGovernor[],
  parties: PartyPositions
): { orderId: string; nppId: string } | null {
  let best: { orderId: string; nppId: string; opposition: number } | null = null;
  for (const order of orders) {
    for (const governor of governors) {
      if (governor.stateId === order.stateId || governor.party === order.issuerParty) continue;
      const position = parties.get(governor.party);
      if (!position) continue;
      const stance = order.axis === "economic" ? position.economic : position.social;
      const opposition = -stance * order.targetLean;
      if (opposition < NPP_CHALLENGE_MIN_OPPOSITION) continue;
      if (!best || opposition > best.opposition) {
        best = { orderId: order.orderId, nppId: governor.nppId, opposition };
      }
    }
  }
  return best ? { orderId: best.orderId, nppId: best.nppId } : null;
}
