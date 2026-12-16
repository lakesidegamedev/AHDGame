import { isUsFloorLeadershipCountry } from "@/lib/countries/us/elections/floorLeadership";
import type { Db, ObjectId } from "mongodb";
import type { Bill } from "@/lib/db/types/legislation";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

export type FloorChamber = "house" | "senate";

/** A gate is attached only to ordinary US legislation created with this feature. */
export function pendingFloorChamber(bill: Bill): FloorChamber | null {
  if (!isUsFloorLeadershipCountry(bill.countryId) || !bill.floorLeadershipGate) return null;
  if (bill.status !== "proposed" && bill.status !== "passed_origin") return null;
  if (bill.currentChamber === "house") return "house";
  if (bill.currentChamber === "senate") return "senate";
  return null;
}

/** A player leader must still hold a seat in the chamber to exercise the gate. */
export async function seatedPlayerFloorLeader(
  db: Db,
  chamber: FloorChamber
): Promise<ObjectId | null> {
  const leader = await congressLeadersCollection(db).findOne({
    role: chamber === "house" ? "majority_leader_house" : "majority_leader_senate",
  });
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
