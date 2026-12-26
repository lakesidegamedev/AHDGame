import type { Db } from "@/lib/mongodb";
import {
  COUNTRY_CONFIGS,
  getSubNationalLegislatureKey,
  type CountryId,
} from "@/lib/constants/countries";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import type { ImpeachmentChamberSnapshot, ImpeachmentVoteValue } from "@/lib/db/types/impeachment";
import {
  getLowerChamberOfficeType,
  getUpperChamberOfficeType,
} from "@/lib/legislature/chamberOfficeType";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

export interface ChamberTally {
  for: number;
  against: number;
  seats: number;
}

/**
 * Impeachment bars, measured against ALL seats in the chamber, never votes
 * cast: an abstention, a partyless bloc, or a seat that never voted counts
 * AGAINST passage. House articles need a strict majority of the full chamber;
 * Senate conviction needs at least two-thirds of the full chamber. Each bar is
 * a numerator/denominator seat share compared with exact integer math, so
 * retuning either bar is a one-line constant edit.
 */
const IMPEACHMENT_HOUSE_BAR = { num: 1, den: 2 } as const;
const IMPEACHMENT_SENATE_BAR = { num: 2, den: 3 } as const;

/** Smallest seat-weighted aye count that carries the House bar at `seats` seats. */
export function houseImpeachmentVotesNeeded(seats: number): number {
  // Strict majority: for * den > seats * num.
  return Math.floor((seats * IMPEACHMENT_HOUSE_BAR.num) / IMPEACHMENT_HOUSE_BAR.den) + 1;
}

/** Smallest seat-weighted aye count that meets the Senate bar at `seats` seats. */
export function senateConvictionVotesNeeded(seats: number): number {
  // Inclusive share: for * den >= seats * num.
  const { num, den } = IMPEACHMENT_SENATE_BAR;
  return Math.ceil((seats * num) / den);
}

/** Country-scoped filter for the officials seated in one impeachment chamber. */
export function impeachmentChamberOfficialFilter(
  countryId: CountryId,
  officeType: string,
  state?: string
): Record<string, unknown> {
  const stateScope = state ? { state } : {};
  return { officeType, ...stateScope, ...officialsCountryScope(countryId) };
}

/**
 * Snapshot the roster of one chamber right now: every seated official's voter
 * key (characterId or `npp_<id>`) mapped to its `seatsHeld` weight, plus the
 * chamber's total seats. Captured when a stage's voting opens and frozen on the
 * case, so the stage is decided on the chamber that sat when it opened even if
 * an election re-seats the chamber in the same turn the window closes.
 */
export async function snapshotImpeachmentChamber(
  db: Db,
  countryId: CountryId,
  officeType: string,
  state?: string
): Promise<ImpeachmentChamberSnapshot> {
  const officials = await electedOfficialsCollection(db)
    .find(impeachmentChamberOfficialFilter(countryId, officeType, state))
    .project<Pick<ElectedOfficial, "characterId" | "nppId" | "seatsHeld">>({
      characterId: 1,
      nppId: 1,
      seatsHeld: 1,
    })
    .toArray();

  const weights: Record<string, number> = {};
  let seats = 0;
  for (const o of officials) {
    const weight = o.seatsHeld ?? 1;
    seats += weight;
    if (o.characterId) weights[o.characterId.toString()] = weight;
    if (o.nppId) weights[`npp_${o.nppId.toString()}`] = weight;
  }
  return { seats, weights };
}

/**
 * Seat-weighted tally of an impeachment vote map for one chamber. Votes are
 * keyed by characterId or `npp_<id>`; each voter contributes the `seatsHeld`
 * weight it held (multi-seat NPP blocs count fully). Abstentions and seats that
 * never voted contribute nothing to for/against, and the full chamber is the
 * denominator, so they count against. The cached tally fields are display-only.
 *
 * Pass the case's `snapshot` (the roster captured when the stage opened) so the
 * ballots are weighted by the chamber that sat during the vote; without one
 * (legacy cases) the live roster is used.
 */
export async function tallyImpeachmentChamber(
  db: Db,
  countryId: CountryId,
  officeType: string,
  votes: Record<string, ImpeachmentVoteValue> | undefined,
  state?: string,
  snapshot?: ImpeachmentChamberSnapshot
): Promise<ChamberTally> {
  let seatByKey: Map<string, number>;
  let seats: number;
  if (snapshot) {
    seatByKey = new Map(Object.entries(snapshot.weights));
    seats = snapshot.seats;
  } else {
    const live = await snapshotImpeachmentChamber(db, countryId, officeType, state);
    seatByKey = new Map(Object.entries(live.weights));
    seats = live.seats;
  }

  let votesFor = 0;
  let votesAgainst = 0;
  if (votes) {
    for (const [key, vote] of Object.entries(votes)) {
      const weight = seatByKey.get(key);
      if (!weight) continue;
      if (vote === "aye") votesFor += weight;
      else if (vote === "nay") votesAgainst += weight;
    }
  }
  return { for: votesFor, against: votesAgainst, seats };
}

/** Total seated weight in one of the case's chambers (the all-seats denominator). */
export async function countChamberSeats(
  db: Db,
  countryId: CountryId,
  officeType: string,
  state?: string
): Promise<number> {
  const officials = await electedOfficialsCollection(db)
    .find(impeachmentChamberOfficialFilter(countryId, officeType, state))
    .project<Pick<ElectedOfficial, "seatsHeld">>({ seatsHeld: 1 })
    .toArray();
  return officials.reduce((sum, o) => sum + (o.seatsHeld ?? 1), 0);
}

/**
 * The chamber that votes at an open case's current stage: the lower chamber
 * during the House stage, the upper chamber (or a governor's state legislature)
 * during the Senate/conviction stage. Null once the case is no longer open.
 */
export function impeachmentStageChamberOfficeType(
  impeachment: Pick<ImpeachmentLite, "targetOffice" | "stage" | "countryId" | "state">
): string | undefined {
  if (impeachment.targetOffice === "governor") {
    return impeachment.stage === "senate"
      ? getSubNationalLegislatureKey(impeachment.countryId)
      : undefined;
  }
  return impeachment.stage === "house"
    ? getLowerChamberOfficeType(impeachment.countryId)
    : getUpperChamberOfficeType(impeachment.countryId);
}

/**
 * The whippable chamber KEY for an open case's current stage, as opposed to
 * {@link impeachmentStageChamberOfficeType}'s office type. Whip documents and
 * the whip panels address chambers by key, and the two differ for some
 * countries (CN's key "npc" vs office "npcDelegate"), so a whip must never be
 * keyed off the office type. Null once the case is no longer open.
 */
export function impeachmentStageChamberKey(
  impeachment: Pick<ImpeachmentLite, "targetOffice" | "stage" | "countryId">
): string | null {
  if (impeachment.stage !== "house" && impeachment.stage !== "senate") return null;
  // A governor is tried in a single sitting of the state legislature, which the
  // case models as its "senate" (conviction) stage; it has no House stage.
  if (impeachment.targetOffice === "governor") {
    return impeachment.stage === "senate"
      ? getSubNationalLegislatureKey(impeachment.countryId)
      : null;
  }
  const config = COUNTRY_CONFIGS[impeachment.countryId];
  const lowerKey = config.legislature.lowerChamber.key;
  if (impeachment.stage === "house") return lowerKey;
  return config.legislature.upperChamber?.key ?? lowerKey;
}

/** Minimal shape of an impeachment doc the chamber helpers need. */
export interface ImpeachmentLite {
  targetOffice: string;
  stage: string;
  countryId: CountryId;
  state?: string;
}

/** House impeaches on a seat-weighted strict majority of ALL chamber seats. */
export function passesHouseImpeachment(t: ChamberTally): boolean {
  return t.for * IMPEACHMENT_HOUSE_BAR.den > t.seats * IMPEACHMENT_HOUSE_BAR.num;
}

/**
 * Senate convicts on a seat-weighted two-thirds of ALL chamber seats (the
 * governor's single-chamber trial uses the same bar). Abstentions and seats
 * that never voted count against conviction; an empty chamber fails.
 */
export function passesSenateConviction(t: ChamberTally): boolean {
  return t.seats > 0 && t.for * IMPEACHMENT_SENATE_BAR.den >= t.seats * IMPEACHMENT_SENATE_BAR.num;
}
