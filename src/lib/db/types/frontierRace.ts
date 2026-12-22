import type { FrontierRaceId } from "@/lib/frontierRaces/rules";

/** One document per programme race, keyed by the race id. */
export interface FrontierRaceState {
  _id: FrontierRaceId;
  /** Points funded so far, by entrant key (`country:US`, `corporation:<id>`). */
  contributions: Record<string, number>;
  /**
   * Points reserved while the payer is being charged. Winner resolution ignores
   * them; they move into `contributions` once the charge succeeds.
   */
  pending?: Record<string, number>;
  /** Display names by entrant key, set when the entrant funds. */
  names: Record<string, string>;
  winner?: { key: string; points: number; turn: number };
  /** Losers with a meaningful stake, fixed when the race is won. */
  losers?: { key: string; points: number }[];
  /** Turn the licence reaches the losers. */
  licenceTurn?: number;
  /** Set once the licence step has been claimed, so it runs once. */
  licencesSettled?: boolean;
  /** Last turn an NPP country placed an automated bid on this race, for replay safety. */
  nppFundedTurns?: Record<string, number>;
  updatedAt: Date;
}
