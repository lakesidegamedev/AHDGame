import type { ObjectId } from "mongodb";
import type { PoliticalParty } from "@/lib/db/types";

/** A successful removal owns one opportunity until the next chair election. */
export interface InterimChairVacancy {
  removalId: ObjectId;
  openedAtTurn: number;
}

/** The vice chair retains their existing seat if selected. */
export interface InterimChairAppointment {
  characterId: ObjectId;
  vacancyId: ObjectId;
  electionId: ObjectId;
}

type InterimParty = Pick<
  PoliticalParty,
  "chairId" | "viceChairId" | "treasurerId" | "committeeIds" | "interimChair"
>;

/** Only current elected committee members can be selected; existing treasurers cannot hold two offices. */
export function isEligibleInterimChair(party: InterimParty, candidateId: ObjectId): boolean {
  return (
    party.committeeIds.some((id) => id.equals(candidateId)) &&
    !party.treasurerId?.equals(candidateId)
  );
}

/** Stale markers do not keep a vacancy blocked after a holder leaves office. */
export function hasActiveInterimChair(party: InterimParty): boolean {
  const id = party.interimChair?.characterId;
  return (
    !!id && (!!party.chairId?.equals(id) || (!party.chairId && !!party.viceChairId?.equals(id)))
  );
}
