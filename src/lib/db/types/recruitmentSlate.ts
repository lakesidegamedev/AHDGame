import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { SlateAssignerRole } from "@/lib/slateAuthority";

/**
 * A `RecruitmentSlate` is a party's planning surface for a single upcoming
 * primary. The chair (national / state / regional, depending on the race
 * scope) populates the slate with invited NPPs and player candidacies; the
 * turn loop's `processElectionEntry` pass converts `accepted` slate
 * candidates into `ElectionCandidate` rows on the primary.
 *
 * Slate ↔ election is 1:1 per (party, election). One slate per party per
 * upcoming primary.
 *
 * Slates are kept after the election resolves (status `archived`) so the
 * chair has a historical view of who they tried to recruit and how it went.
 */
export type RecruitmentSlatePriority = "high" | "defend" | "primary_threat" | "none";

export interface RecruitmentSlate {
  _id: ObjectId;
  countryId: CountryId;
  /** PoliticalParty.sequentialId as a string — same encoding used by caucuses + standing orders. */
  partyId: string;

  electionId: ObjectId;

  /** Denormalized for the country-map view (state aggregates without joining to elections). */
  state: string;
  /** Denormalized snapshot of `Election.electionType` so archived slates remain readable. */
  electionType: string;

  /** Chair-set strategic tag. Drives auto-fill ordering and UI tinting. */
  priority: RecruitmentSlatePriority;

  /** Free-form chair note shown on the slate header. */
  notes?: string;

  /**
   * `archived` once the parent election resolves; we no longer auto-respond
   * or accept invites against an archived slate.
   */
  archivedAt: Date | null;

  /** Character _id of the chair who created the slate, or null if turn-loop-seeded. */
  createdBy: ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Why a slate row never made it onto the ballot. Two sources write it:
 *
 * - `decideNPPSlateResponse`, when the NPP itself declines the invitation.
 * - the turn's `fileAcceptedSlateRows` pass, when an accepted row cannot be
 *   converted into an `ElectionCandidate`.
 *
 * Stored on `SlateCandidate.refusalReason` so the chair can see why the
 * recruit fell through. Kept as a small enum (not free text) so the UI can
 * render localized labels.
 */
export type SlateRefusalReason =
  | "low_relationship"
  | "low_ambition"
  | "low_compliance"
  | "race_priority_mismatch"
  | "in_other_race"
  | "cooldown"
  | "retired"
  /**
   * Filing: the row is not eligible in the race's region — the candidate is
   * homed elsewhere. Rows written before the UK regional-party gate was
   * removed also carry this reason for a party-level geography rule that no
   * longer exists.
   */
  | "ineligible_region"
  /**
   * Filing: another chair-slated candidate of the same party already held the
   * one slot the party was allowed. Kept for rows written before the per-race
   * cap replaced the single-slot rule; nothing writes it now, and its
   * successor is `slate_full`.
   */
  | "slot_taken"
  /** Filing: the party itself may not field NPP candidates in this race. */
  | "party_restricted"
  /** Filing: the NPP retired, moved, or is no longer reachable for this race. */
  | "npp_unavailable"
  /** Filing: the chair slated this NPP into more than one race; another row won. */
  | "already_slated_elsewhere"
  /**
   * Filing: the party already holds every slot on this race, so the row could
   * not go on the ballot. See `SLATE_ASSIGNMENT_CAP` for what holds a slot.
   */
  | "slate_full"
  /**
   * Filing: the NPP already holds a Commons seat in the by-election's region,
   * and a `special_commons` race fills only vacated seats, so seating them
   * would double-seat them under additive resolution. They stand again once
   * seatless.
   */
  | "seat_not_on_ballot";

export type SlateCandidateStatus =
  "invited" | "considering" | "accepted" | "declined" | "withdrawn" | "filed";

export type SlateCandidateType = "npp" | "character";

export interface SlateCandidate {
  _id: ObjectId;
  slateId: ObjectId;

  /** Denormalized for fast queries (e.g. "all slate rows for this election"). */
  electionId: ObjectId;
  partyId: string;
  countryId: CountryId;

  candidateType: SlateCandidateType;
  /** NPP._id when candidateType="npp"; Character._id when candidateType="character". */
  candidateId: ObjectId;
  /** Snapshot of the candidate's display name at invite time. Stable when names change. */
  candidateName: string;
  /** Snapshot of the candidate's home state at invite time. */
  homeState: string;
  /** Character who manually assigned the row, if any. */
  assignedByCharacterId?: ObjectId | null;
  /** Snapshot of the assigner's display name for audit/UI readability. */
  assignedByCharacterName?: string | null;
  /** Snapshot of the assigning office so state-chair buffs persist even if roles later change. */
  assignedByRole?: SlateAssignerRole | null;

  status: SlateCandidateStatus;

  /**
   * Deterministic 0–100 fit score computed at invite time from
   * relationship + ambition + race priority. Surfaced on the slate row so
   * the chair sees why the resolver leans the way it does.
   */
  fitScore: number;

  /** Optional invitation note from the chair. */
  invitationNote?: string;

  /** Set when the resolver writes a decline; null otherwise. */
  refusalReason: SlateRefusalReason | null;

  /**
   * `true` when the row was inserted by the turn loop (incumbent auto-slate
   * or unfilled-slot fallback). Chair-issued invites have `autoFilled: false`.
   */
  autoFilled: boolean;

  /** Set when the candidate (or the resolver, on their behalf) responds. */
  invitedAt: Date;
  respondedAt: Date | null;

  /** Stamped when the candidate gets converted into an `ElectionCandidate` row. */
  filedAt: Date | null;

  createdAt: Date;
  updatedAt: Date;
}
