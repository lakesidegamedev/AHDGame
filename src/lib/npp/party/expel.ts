import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { Character } from "@/lib/db/types/character";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { slateCandidatesCollection } from "@/lib/db/repositories/slateCandidates";
import { electionStatusBlocksFurtherEntry } from "@/lib/elections/activeCandidacy";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { clearNppPartyAssociations } from "./admission";

/** Called in the same economic transaction as the national chair's party claim. */
export async function expelNppBetweenTerms(
  db: Db,
  input: {
    countryId: CountryId;
    partyId: string;
    chair: Pick<Character, "_id" | "party" | "countryId">;
    nppId: ObjectId;
    now: Date;
  }
) {
  const { countryId, chair, nppId, now } = input;
  const party = await findPartyBySequentialId(db, input.partyId, countryId);
  if (!party || party.isDefunct)
    return { ok: false as const, status: 404, error: "Party not found." };
  const partyId = String(party.sequentialId);
  if (
    (chair.countryId ?? "US") !== countryId ||
    chair.party !== partyId ||
    !party.chairId?.equals(chair._id)
  ) {
    return {
      ok: false as const,
      status: 403,
      error: "Only the national party chair can expel an NPP.",
    };
  }
  const members = nppsCollection(db);
  const npp = await members.findOne({ _id: nppId, party: partyId, retiredAt: null });
  if (!npp || (npp.countryId ?? "US") !== countryId)
    return { ok: false as const, status: 404, error: "This politician is no longer in the party." };
  const [office, candidates, slates, currentTurn] = await Promise.all([
    electedOfficialsCollection(db).findOne({ nppId }, { projection: { _id: 1 } }),
    electionCandidatesCollection(db)
      .find(
        {
          status: "active",
          $or: [{ nppId }, { characterId: nppId, isNPP: true }],
        },
        { projection: { electionId: 1 } }
      )
      .toArray(),
    slateCandidatesCollection(db)
      .find(
        {
          candidateType: "npp",
          candidateId: nppId,
          status: { $in: ["accepted", "filed"] },
        },
        { projection: { electionId: 1 } }
      )
      .toArray(),
    getCurrentTurn(db),
  ]);
  const linkedElections = new Map(
    [...candidates, ...slates].map((row) => [row.electionId.toString(), row.electionId])
  );
  const elections = linkedElections.size
    ? await electionsCollection(db)
        .find(
          { _id: { $in: [...linkedElections.values()] } },
          {
            projection: { status: 1 },
          }
        )
        .toArray()
    : [];
  if (
    npp.currentOffice ||
    office ||
    elections.length !== linkedElections.size ||
    elections.some((election) => electionStatusBlocksFurtherEntry(election.status))
  ) {
    return {
      ok: false as const,
      status: 409,
      error: "Expulsion is available between terms, with no active candidacy or slate commitment.",
    };
  }
  const leadership = await politicalPartiesCollection(db).updateOne(
    { _id: party._id, chairId: chair._id, isDefunct: { $ne: true } },
    { $set: { updatedAt: now } }
  );
  if (leadership.matchedCount !== 1)
    return {
      ok: false as const,
      status: 409,
      error: "The party chair changed. Refresh and try again.",
    };
  const changed = await members.updateOne(
    { _id: nppId, party: partyId, retiredAt: null, currentOffice: null },
    {
      $set: { party: "", factionId: null, lastPartySwitchTurn: currentTurn, updatedAt: now },
      $addToSet: { expelledFromParties: party._id.toString() },
      $inc: { partyAdmissionRevision: 1 },
    }
  );
  if (changed.matchedCount !== 1)
    return {
      ok: false as const,
      status: 409,
      error: "The politician's status changed. Refresh and try again.",
    };
  await clearNppPartyAssociations(db, [nppId], now);
  return { ok: true as const, name: npp.name };
}
