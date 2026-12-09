import type { UnitDomain } from "@/lib/db/types/militaryUnit";
import type { BoardUrgency } from "@/lib/military/procurementBoard/rules";

/**
 * One requirement the ministry is posting for its own country, as the defence seat sees it.
 *
 * The ministry authors these itself every turn, so the panel that shows them is a read-back of
 * the department's own instruction to industry, not a bid anyone made. It carries the clock the
 * supplier is working against: a posting is withdrawn if nobody signs it.
 */
export interface DefenceBoardPostingView {
  _id: string;
  name: string;
  component: UnitDomain;
  grade: number;
  lots: number;
  pricePerLot: number;
  /** Price per lot times lots, the whole obligation if someone signs it. */
  value: number;
  /** Why the ministry posted it: arsenal shortfall, reserve requirement or re-equipment. */
  basisText: string;
  /** Rush orders pay more and are due sooner. */
  urgency?: BoardUrgency;
  /** Turns from signing to the delivery deadline. */
  windowTurns?: number;
  note: string;
  postedTurn: number;
  expiresTurn: number;
  /** Turns left to be signed, counting the current one. */
  turnsLeft: number;
}
