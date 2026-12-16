import type { Db, ObjectId } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";

/** Only the candidate's own active race may fund their regional ads. */
export async function adFundingCampaigns(
  db: Db,
  owner: Character,
  region: string,
  turn: number,
  id?: ObjectId
) {
  const campaigns = await campaignsCollection(db)
    .find(
      { candidateId: owner._id, status: { $ne: "archived" }, ...(id && { _id: id }) },
      { projection: { electionId: 1, actions: 1, funds: 1 } }
    )
    .toArray();
  if (!campaigns.length) return [];
  const candidates = await electionCandidatesCollection(db)
    .find(
      {
        characterId: owner._id,
        electionId: { $in: campaigns.map((c) => c.electionId) },
        status: "active",
        campaignSuspended: { $ne: true },
      },
      { projection: { electionId: 1 } }
    )
    .toArray();
  if (!candidates.length) return [];
  const races = await electionsCollection(db)
    .find(
      {
        _id: { $in: candidates.map((c) => c.electionId) },
        countryId: owner.countryId,
        status: "active",
      },
      { projection: { electionType: 1, state: 1, startTurn: 1, endTurn: 1 } }
    )
    .toArray();
  return campaigns.flatMap((c) => {
    const race = races.find((r) => r._id.equals(c.electionId));
    if (
      !race ||
      (race.startTurn != null && race.startTurn > turn) ||
      (race.endTurn != null && race.endTurn <= turn)
    )
      return [];
    if (
      !["president", "uachtaran", "special_president"].includes(race.electionType) &&
      race.state !== region
    )
      return [];
    return [
      {
        id: c._id.toString(),
        office: race.electionType,
        region: race.state,
        actions: c.actions ?? 0,
        funds: c.funds ?? 0,
      },
    ];
  });
}
