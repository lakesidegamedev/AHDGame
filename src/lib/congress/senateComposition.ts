/**
 * Senate composition: seat counts by party and majority/minority bloc designation.
 * Used for Pro Tempore bloc eligibility, Majority Leader largest-party eligibility,
 * Minority Leader opposition eligibility, and Congress UI.
 */
import type { Db } from "@/lib/mongodb";
import type { PoliticalParty } from "@/lib/db/types/party";
import { getUsChamberComposition, type UsChamberComposition } from "./congressChamberComposition";

export type { PartySeats } from "./congressChamberComposition";
export type SenateComposition = UsChamberComposition;

export function getSenateComposition(
  db: Db,
  partyMap: Map<string, PoliticalParty>
): Promise<SenateComposition> {
  return getUsChamberComposition(db, "senate", partyMap);
}
