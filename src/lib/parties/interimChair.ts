import type { ObjectId } from "mongodb";
import type { PoliticalParty } from "@/lib/db/types/party";
import {
  hasActiveInterimChair as hasActiveInterimChairRule,
  isEligibleInterimChair as isEligibleInterimChairRule,
  type InterimChairSeats,
} from "./rules/interimChair";

type InterimParty = Pick<
  PoliticalParty,
  "chairId" | "viceChairId" | "treasurerId" | "committeeIds" | "interimChair"
>;

function seats(party: InterimParty): InterimChairSeats {
  return {
    chairId: party.chairId?.toString() ?? null,
    viceChairId: party.viceChairId?.toString() ?? null,
    treasurerId: party.treasurerId?.toString() ?? null,
    committeeIds: (party.committeeIds ?? []).map((id) => id.toString()),
    interimChairId: party.interimChair?.characterId.toString() ?? null,
  };
}

export function isEligibleInterimChair(party: InterimParty, candidateId: ObjectId): boolean {
  return isEligibleInterimChairRule(seats(party), candidateId.toString());
}

export function hasActiveInterimChair(party: InterimParty): boolean {
  return hasActiveInterimChairRule(seats(party));
}
