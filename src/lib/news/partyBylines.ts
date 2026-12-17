import { ObjectId, type Db, type Filter } from "mongodb";
import { badRequest, forbidden } from "@/lib/api/errors";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import type { Character } from "@/lib/db/types/character";
import type { PartyNewsPublisher } from "@/lib/db/types/newsPost";
import type { PoliticalParty } from "@/lib/db/types/party";
import { activeNewsCharacter } from "./activeNewsCharacter";

type PartyAuthor = Pick<Character, "_id" | "party" | "countryId">;

function partyBylineAccess(character: PartyAuthor): Filter<PoliticalParty> {
  return {
    countryId: character.countryId ?? "US",
    sequentialId: Number(character.party),
    mergedIntoPartyId: { $exists: false },
    $or: [{ chairId: character._id }, { chairId: null, viceChairId: character._id }],
  };
}

function partyPublisher(
  party: Pick<PoliticalParty, "_id" | "name" | "countryId" | "sequentialId">
): PartyNewsPublisher {
  return {
    kind: "party",
    id: party._id.toHexString(),
    name: party.name,
    countryId: party.countryId,
    sequentialId: party.sequentialId,
  };
}

export async function listPartyByline(db: Db, userId: string): Promise<PartyNewsPublisher | null> {
  const character = await activeNewsCharacter(db, userId);
  if (!character || !Number.isSafeInteger(Number(character.party))) return null;
  const party = await politicalPartiesCollection(db).findOne(partyBylineAccess(character), {
    projection: { name: 1, countryId: 1, sequentialId: 1 },
  });
  return party ? partyPublisher(party) : null;
}

export async function resolvePartyByline(
  db: Db,
  character: PartyAuthor,
  partyId: string
): Promise<PartyNewsPublisher> {
  if (!ObjectId.isValid(partyId)) throw badRequest("Invalid political party.");
  if (!Number.isSafeInteger(Number(character.party))) {
    throw forbidden("Only the party chair can publish for this party.");
  }
  const parties = politicalPartiesCollection(db);
  const filter = { ...partyBylineAccess(character), _id: new ObjectId(partyId) };
  const projection = { name: 1, countryId: 1, sequentialId: 1 };
  const party = await parties.findOneAndUpdate(
    filter,
    { $inc: { newsPublicationRevision: 1 } },
    { projection }
  );
  if (!party) throw forbidden("Only the party chair can publish for this party.");
  return partyPublisher(party);
}
