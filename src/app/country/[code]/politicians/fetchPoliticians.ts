import { getDb } from "@/lib/mongodb";
import { type CountryId } from "@/lib/constants/countries";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import type { Character } from "@/lib/db/types/character";
import type { NPP } from "@/lib/db/types/npp";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PoliticianData } from "@/lib/politicians/types";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";

export interface PoliticiansResult {
  politicians: PoliticianData[];
  playerCount: number;
  nppCount: number;
}

type PoliticianCharacter = Pick<
  Character,
  | "_id"
  | "sequentialId"
  | "name"
  | "avatarUrl"
  | "userId"
  | "party"
  | "countryId"
  | "homeState"
  | "currentOffice"
  | "politicalInfluence"
  | "nationalInfluence"
  | "favorability"
  | "funds"
  | "currencyBalances"
> & {
  _userRole?: string;
  _userIsAdmin?: boolean;
};

export async function fetchPoliticians(countryId: CountryId): Promise<PoliticiansResult> {
  const db = await getDb();
  const countryFilter = { countryId };

  const [characters, npps] = await Promise.all([
    charactersCollection(db)
      .aggregate<PoliticianCharacter>([
        { $match: countryFilter },
        {
          $lookup: {
            from: "users",
            // Typed equality join (userId and users._id are both ObjectIds) so
            // the _id index is used. The previous $expr compared $toString(_id)
            // to the raw ObjectId, which never matched and skipped the index.
            localField: "userId",
            foreignField: "_id",
            pipeline: [{ $project: { isBanned: 1, role: 1, isAdmin: 1 } }],
            as: "_user",
          },
        },
        { $addFields: { _userDoc: { $arrayElemAt: ["$_user", 0] } } },
        { $match: { $or: [{ "_userDoc.isBanned": { $ne: true } }, { _userDoc: null }] } },
        { $sort: { politicalInfluence: -1, name: 1 } },
        {
          $project: {
            _id: 1,
            sequentialId: 1,
            name: 1,
            avatarUrl: 1,
            userId: 1,
            party: 1,
            countryId: 1,
            homeState: 1,
            currentOffice: 1,
            politicalInfluence: 1,
            nationalInfluence: 1,
            favorability: 1,
            funds: 1,
            currencyBalances: 1,
            _userRole: "$_userDoc.role",
            _userIsAdmin: "$_userDoc.isAdmin",
          },
        },
      ])
      .toArray(),
    nppsCollection(db)
      .find({ retiredAt: null, ...countryFilter })
      .project({
        _id: 1,
        name: 1,
        avatarUrl: 1,
        borderKey: 1,
        tintColor: 1,
        party: 1,
        countryId: 1,
        homeState: 1,
        currentOffice: 1,
        politicalInfluence: 1,
        favorability: 1,
      })
      .sort({ politicalInfluence: -1, name: 1 })
      .toArray(),
  ]);

  const allHomeStateIds = [
    ...new Set(
      [...characters.map((c) => c.homeState as string), ...npps.map((n) => n.homeState)].filter(
        Boolean
      )
    ),
  ];
  const [stateNameDocs, partyDocs] = await Promise.all([
    statesCollection<{ _id: string; name: string }>(db)
      .find({ _id: { $in: allHomeStateIds } }, { projection: { name: 1 } })
      .toArray(),
    politicalPartiesCollection(db)
      .find({ countryId }, { projection: { sequentialId: 1, name: 1, color: 1, countryId: 1 } })
      .toArray(),
  ]);
  const stateNameMap = new Map(stateNameDocs.map((s) => [s._id, s.name]));
  const borderMap = await fetchBordersByUserIds(
    db,
    characters.map((c) => c.userId).filter((id): id is NonNullable<typeof id> => Boolean(id))
  );

  const partyMap = new Map<string, { name: string; color: string; countryId: CountryId }>();
  for (const party of partyDocs) {
    const info = { name: party.name, color: party.color, countryId: party.countryId };
    partyMap.set(String(party.sequentialId), info);
    partyMap.set(party._id.toString(), info);
  }

  const playerPoliticians: PoliticianData[] = characters.map((character) => {
    const partyInfo = partyMap.get(character.party);
    const charCountry: CountryId = character.countryId ?? "US";
    const border = character.userId ? borderMap.get(character.userId.toString()) : undefined;
    return {
      id: character._id.toString(),
      sequentialId: character.sequentialId,
      name: character.name,
      avatarUrl: character.avatarUrl ?? undefined,
      borderKey: border?.borderKey ?? null,
      tintColor: border?.tintColor ?? null,
      party: character.party,
      partyName: partyInfo?.name,
      partyColor: partyInfo?.color,
      countryId: charCountry,
      homeState: character.homeState,
      homeStateName: stateNameMap.get(character.homeState) ?? character.homeState,
      currentOffice: getOfficeLabel(character.currentOffice, charCountry),
      officeType: character.currentOffice?.type ?? null,
      politicalInfluence: character.politicalInfluence || 0,
      nationalInfluence: character.nationalInfluence ?? 0,
      favorability: character.favorability ?? 50,
      // Local home-currency balance; the canonical source, not the FX-mirrored anchor value.
      funds: character.currencyBalances?.campaign ?? character.funds ?? 0,
      isNPP: false,
      isAdmin: character._userIsAdmin === true || character._userRole === "admin",
      isModerator:
        character._userRole === "moderator" ||
        character._userRole === "admin" ||
        character._userIsAdmin === true,
    };
  });

  const nppPoliticians: PoliticianData[] = npps.map((npp) => {
    const partyInfo = partyMap.get(npp.party);
    const nppCountry: CountryId = npp.countryId ?? "US";
    return {
      id: npp._id.toString(),
      name: npp.name,
      avatarUrl: npp.avatarUrl ?? undefined,
      borderKey: npp.borderKey ?? null,
      tintColor: npp.tintColor ?? null,
      party: npp.party,
      partyName: partyInfo?.name,
      partyColor: partyInfo?.color,
      countryId: nppCountry,
      homeState: npp.homeState,
      homeStateName: stateNameMap.get(npp.homeState) ?? npp.homeState,
      currentOffice: getOfficeLabel(npp.currentOffice, nppCountry),
      officeType: npp.currentOffice?.type ?? null,
      politicalInfluence: npp.politicalInfluence || 0,
      nationalInfluence: 0,
      favorability: npp.favorability ?? 50,
      funds: null,
      isNPP: true,
    };
  });

  const allPoliticians = [...playerPoliticians, ...nppPoliticians].sort(
    (a, b) => b.politicalInfluence - a.politicalInfluence
  );

  return {
    politicians: allPoliticians,
    playerCount: playerPoliticians.length,
    nppCount: nppPoliticians.length,
  };
}
