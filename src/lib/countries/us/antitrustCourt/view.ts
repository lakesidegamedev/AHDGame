import type { Db, ObjectId } from "mongodb";
import { antitrustCourtCasesCollection } from "@/lib/db/repositories/antitrustCourtCases";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { supremeCourtSeatsCollection } from "@/lib/db/repositories/supremeCourtSeats";
import { antitrustCourtJusticeFilter, attorneyGeneralCourtFilter } from "./commands";

async function availableHoldings(db: Db) {
  const targets = await corporationsCollection(db)
    .find(
      { "shareholders.corporationId": { $exists: true } },
      { projection: { name: 1, shareholders: 1 } }
    )
    .sort({ name: 1 })
    .toArray();
  const owners = new Map<string, ObjectId>();
  for (const target of targets) {
    for (const holding of target.shareholders ?? []) {
      if (holding.corporationId && holding.shares > 0) {
        owners.set(holding.corporationId.toHexString(), holding.corporationId);
      }
    }
  }
  if (!owners.size) return [];
  const companies = await corporationsCollection(db)
    .find({ _id: { $in: [...owners.values()] } }, { projection: { name: 1 } })
    .toArray();
  const names = new Map(companies.map((company) => [company._id.toHexString(), company.name]));
  return targets.flatMap((target) =>
    (target.shareholders ?? []).flatMap((holding) => {
      const respondentId = holding.corporationId?.toHexString();
      const respondentName = respondentId && names.get(respondentId);
      if (
        !respondentId ||
        !respondentName ||
        holding.shares <= 0 ||
        target._id.equals(respondentId)
      ) {
        return [];
      }
      return [
        {
          respondentId,
          respondentName,
          targetId: target._id.toHexString(),
          targetName: target.name,
        },
      ];
    })
  );
}

export async function getAntitrustCourtView(
  db: Db,
  characterId: ObjectId | undefined,
  turn: number
) {
  const collection = antitrustCourtCasesCollection(db);
  const [authority, seat, active, decided] = await Promise.all([
    characterId && cabinetMembersCollection(db).findOne(attorneyGeneralCourtFilter(characterId)),
    characterId &&
      supremeCourtSeatsCollection(db).findOne(antitrustCourtJusticeFilter(characterId)),
    collection
      .find({ status: { $in: ["pending", "ordered"] } })
      .sort({ decideByTurn: 1 })
      .toArray(),
    collection
      .find({ status: { $in: ["dismissed", "enforced"] } })
      .sort({ decidedTurn: -1 })
      .limit(24)
      .toArray(),
  ]);
  const eligiblePairs = authority ? await availableHoldings(db) : [];
  return {
    canFile: !!authority,
    canVote: !!seat?.seatedAt,
    eligiblePairs: eligiblePairs.filter(
      (pair) =>
        !active.some(
          (item) =>
            item.respondentId.equals(pair.respondentId) && item.targetId.equals(pair.targetId)
        )
    ),
    cases: [...active, ...decided].map((item) => {
      const vote = seat && item.votes[String(seat.seatNumber)];
      return {
        id: item._id.toHexString(),
        respondentId: item.respondentId.toHexString(),
        respondentName: item.respondentName,
        targetId: item.targetId.toHexString(),
        targetName: item.targetName,
        decideByTurn: item.decideByTurn,
        status: item.status,
        votingOpen: item.status === "pending" && turn < item.decideByTurn,
        tally: item.tally,
        sharesDivested: item.sharesDivested,
        ...(vote &&
        characterId?.equals(vote.characterId) &&
        vote.tenureId === seat?.seatedAt?.toISOString()
          ? { myVote: vote.vote }
          : {}),
      };
    }),
  };
}
