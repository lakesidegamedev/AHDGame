import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { UnitDomain } from "@/lib/db/types/militaryUnit";
import type { BoardBasis, BoardUrgency } from "@/lib/military/procurementBoard/rules";

/**
 * One posted requirement on a country's defence board.
 *
 * The ministry publishes these itself, every turn, from the shortfall between the arsenal
 * it wants and the arsenal it has. A corporation signs one directly: there is no bidding
 * round, because a reserve requirement is not a competition, it is an order the country
 * needs filled. Contracts a minister wants competed still go through the tender board.
 *
 * `taken` is terminal and carries the contract it became, so the same offer can never be
 * signed twice, and a repair can find what it produced.
 */
export interface DefenceBoardOffer {
  _id: ObjectId;
  countryId: CountryId;
  programmeId: string;
  /** Display name of the platform, e.g. "F-4 Phantom II". */
  name: string;
  component: UnitDomain;
  grade: 0 | 1 | 2 | 3;
  lots: number;
  /** Local currency per lot, struck at posting exactly as a tender is awarded. */
  pricePerLot: number;
  /** Turns from signing to the delivery deadline. */
  windowTurns: number;
  /** Supplier standing (0..100) required to sign. */
  minStanding: number;
  /** Why the ministry posted it. */
  basis: BoardBasis;
  /** Absent on postings written before rush orders existed; read as standard. */
  urgency?: BoardUrgency;
  /** Where the requirement came from, in plain text, for the board to explain itself. */
  note: string;
  postedTurn: number;
  /** Unsigned offers are withdrawn after this turn. */
  expiresTurn: number;
  status: "open" | "taken" | "expired";
  takenBy?: ObjectId;
  takenTurn?: number;
  contractId?: ObjectId;
}

/** Text for the reasons a requirement exists. */
export const BOARD_BASIS_TEXT: Record<BoardBasis, string> = {
  deficit: "Arsenal shortfall",
  reserve: "Reserve requirement",
  modernisation: "Re-equipment programme",
  manual: "Ministerial requirement",
};
