import { isUsFloorLeadershipCountry } from "@/lib/countries/us/elections/floorLeadership";
import type { Db, ObjectId } from "mongodb";
import type { Bill } from "@/lib/db/types/legislation";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

export type FloorChamber = "house" | "senate";
type FloorVoteLeaderRole = "speaker_of_the_house" | "majority_leader_senate";

/**
 * Who holds the floor for ordinary US bills: the Speaker of the House decides
 * House floor votes and the Senate Majority Leader decides Senate floor votes.
 */
export function floorVoteLeaderRole(chamber: FloorChamber): FloorVoteLeaderRole {
  return chamber === "house" ? "speaker_of_the_house" : "majority_leader_senate";
}

/** Title of the chamber's floor vote decider, for player-facing copy. */
export function floorVoteLeaderTitle(chamber: FloorChamber): string {
  return chamber === "house" ? "Speaker of the House" : "Senate Majority Leader";
}

/** A gate is attached only to ordinary US legislation created with this feature. */
export function pendingFloorChamber(bill: Bill): FloorChamber | null {
  if (!isUsFloorLeadershipCountry(bill.countryId) || !bill.floorLeadershipGate) return null;
  if (bill.status !== "proposed" && bill.status !== "passed_origin") return null;
  if (bill.currentChamber === "house") return "house";
  if (bill.currentChamber === "senate") return "senate";
  return null;
}

/** A player leader must still hold a seat in the chamber to exercise a congress role. */
export async function seatedPlayerForCongressRole(
  db: Db,
  chamber: FloorChamber,
  role: FloorVoteLeaderRole | "majority_leader_house"
): Promise<ObjectId | null> {
  const leader = await congressLeadersCollection(db).findOne({ role });
  if (!leader?.characterId) return null;
  const seat = await electedOfficialsCollection(db).findOne({
    officeType: chamber,
    characterId: leader.characterId,
    isNPP: { $ne: true },
    $and: [
      { $or: [{ countryId: "US" }, { countryId: { $exists: false } }] },
      { $or: [{ seatsHeld: { $gt: 0 } }, { seatsHeld: { $exists: false } }] },
    ],
  });
  return seat ? leader.characterId : null;
}

/** The seated player who may open or decline a US floor vote in this chamber. */
export function seatedPlayerFloorLeader(db: Db, chamber: FloorChamber): Promise<ObjectId | null> {
  return seatedPlayerForCongressRole(db, chamber, floorVoteLeaderRole(chamber));
}

/** Bump the chamber leader's floor vote revision for a vacant-seat opening. */
export async function bumpFloorVoteRevision(db: Db, chamber: FloorChamber): Promise<void> {
  await congressLeadersCollection(db).updateOne(
    { role: floorVoteLeaderRole(chamber) },
    { $inc: { floorVoteRevision: 1 } }
  );
}

/** Open exactly the waiting stage, preserving the completed origin tally. */
export function floorOpeningFields(bill: Bill, now: Date, currentTurn: number): Partial<Bill> {
  const end = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  return bill.status === "passed_origin"
    ? {
        status: "active_other",
        otherChamberVotingStartedAt: now,
        otherChamberVotingEndsAt: end,
        otherChamberVotingEndsOnTurn: currentTurn + 24,
        updatedAt: now,
      }
    : {
        status: "active",
        votingStartedAt: now,
        votingEndsAt: end,
        votingEndsOnTurn: currentTurn + 24,
        updatedAt: now,
      };
}
