import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { WhippedFromVoteMap } from "./legislation";

export type ImpeachmentStage =
  | "house" // articles filed, lower chamber voting to impeach
  | "senate" // impeached, upper chamber voting to convict
  | "convicted" // 2/3 upper chamber — target removed
  | "acquitted" // upper chamber failed to convict
  | "dismissed" // lower chamber failed to impeach
  | "cancelled"; // target already left office / auto-cancelled

export type ImpeachmentVoteValue = "aye" | "nay" | "abstain";

/**
 * Frozen roster of the chamber trying a case, captured when that stage's
 * voting opened (filing, or the House->Senate advance). `weights` maps a voter
 * key (characterId or `npp_<id>`) to the seats it held then, and `seats` is the
 * whole chamber at that moment. A stage is decided on the chamber that sat
 * when it opened, so an election resolving on the same turn the voting window
 * closes cannot re-weight the ballots after they were cast.
 */
export interface ImpeachmentChamberSnapshot {
  seats: number;
  weights: Record<string, number>;
}

/**
 * A two-chamber presidential impeachment. Modeled on {@link NoConfidenceVote}
 * but with a sequential House (impeach on a seat-weighted majority of ALL
 * seats) then Senate (convict on a seat-weighted two-thirds of ALL seats) state
 * machine. On conviction the target executive seat is vacated and the existing
 * `presidentialSuccession` turn phase promotes the VP. Presidential systems
 * only (parliamentary countries use no-confidence).
 */
export interface Impeachment {
  _id: ObjectId;
  countryId: CountryId;

  // Target — the sitting executive being impeached (player character).
  targetCharacterId?: ObjectId;
  targetNppId?: ObjectId;
  targetCabinetHolder?: { kind: "character" | "npp"; id: ObjectId };
  targetName: string;
  targetCabinetMemberId?: ObjectId;
  targetCabinetNominationId?: ObjectId;
  targetCabinetSeatedAt?: Date;
  targetOffice: string; // executive office key: "president" (national) | "governor" (state)
  /** Set for state-scoped offices (governor): the state whose legislature tries the case. */
  state?: string;

  // Filer: a sitting legislator. Existing character-filed records remain valid.
  filedByCharacterId?: ObjectId;
  /** Seated NPP sponsor for chair-directed filings. */
  filedByNppId?: ObjectId;
  /** Player who authorized an NPP filing. */
  requestedByCharacterId?: ObjectId;
  /** Public name snapshot of the player directing the NPP filer. */
  requestedByName?: string;
  filedByName: string;

  // Stage machine
  stage: ImpeachmentStage;

  // House vote (impeachment). Votes keyed by characterId or `npp_<id>`.
  houseVotesFor: number;
  houseVotesAgainst: number;
  houseVotesAbstain: number;
  houseVotes: Record<string, ImpeachmentVoteValue>;
  houseVotingEndsOnTurn: number;

  // Senate vote (conviction). Null timing until the House impeaches.
  senateVotesFor: number;
  senateVotesAgainst: number;
  senateVotesAbstain: number;
  senateVotes: Record<string, ImpeachmentVoteValue>;
  senateVotingEndsOnTurn: number | null;

  /** Chamber roster captured when each stage's voting opened (legacy cases lack these). */
  houseChamber?: ImpeachmentChamberSnapshot;
  senateChamber?: ImpeachmentChamberSnapshot;

  whippedFromVote?: WhippedFromVoteMap;

  // Cooldown anchor + lifecycle
  turnFiled: number;
  resolvedOnTurn?: number | null;
  createdAt: Date;
  updatedAt: Date;
}
