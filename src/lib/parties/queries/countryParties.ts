import { ObjectId, type Db, type Document } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { PoliticalParty } from "@/lib/db/types/party";
import { resolvePartyTier } from "@/lib/parties/partyTier";
import { getPartyFrontiers } from "@/lib/parties/partyFrontier";
import {
  countDisplayedPartyPlayers,
  type PartyPlayerUser,
} from "@/lib/parties/rules/displayedPlayers";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { usersCollection } from "@/lib/db/repositories/users";
import { loadPartyOrganizationByRegion } from "@/lib/registration/partyOrganization";
import { getPartyHex } from "@/lib/utils/politics";

export interface CountryPartyListItem {
  id: string;
  objectId: string;
  sequentialId: number;
  countryId: CountryId;
  name: string;
  abbreviation: string;
  color: string;
  discordInviteUrl: string | null;
  economicPosition: number;
  socialPosition: number;
  chair: {
    id: string;
    sequentialId?: number;
    name: string;
    avatarUrl?: string | null;
    borderKey?: string | null;
    tintColor?: string | null;
  } | null;
  viceChair: {
    id: string;
    sequentialId?: number;
    name: string;
    avatarUrl?: string | null;
    borderKey?: string | null;
    tintColor?: string | null;
  } | null;
  treasurer: {
    id: string;
    sequentialId?: number;
    name: string;
    avatarUrl?: string | null;
    borderKey?: string | null;
    tintColor?: string | null;
  } | null;
  leadershipTitles: PoliticalParty["leadershipTitles"];
  treasury: number;
  memberCount: number;
  playerCount: number;
  nppCount: number;
  isDefault: boolean;
  tier: "major" | "minor";
  regimeStatus: "ruling" | "approved" | "banned" | null;
  createdAt: string;
  organizationByRegion?: Record<string, number>;
  frontierRegions?: string[] | null;
  membershipMode?: PoliticalParty["membershipMode"];
}

export interface CountryPartyOrgItem {
  id: string;
  name: string;
  abbreviation: string;
  color: string;
  totalOrg: number;
}

export interface LoadCountryPartiesOptions {
  includeOrg?: boolean;
  includeRegionalOrg?: boolean;
  includeFrontier?: boolean;
}

export async function loadCountryParties(
  db: Db,
  countryId: CountryId,
  options: LoadCountryPartiesOptions = {}
): Promise<{ parties: CountryPartyListItem[]; orgParties?: CountryPartyOrgItem[] }> {
  const { includeOrg = false, includeRegionalOrg = false, includeFrontier = false } = options;

  // Exclude defunct (merged-away) parties from active listings.
  const partyFilter = { countryId, isDefunct: { $ne: true } };

  const parties = await politicalPartiesCollection(db)
    .find(partyFilter)
    .project<PoliticalParty>({
      _id: 1,
      sequentialId: 1,
      countryId: 1,
      name: 1,
      abbreviation: 1,
      color: 1,
      discordInviteUrl: 1,
      economicPosition: 1,
      socialPosition: 1,
      chairId: 1,
      viceChairId: 1,
      treasurerId: 1,
      leadershipTitles: 1,
      treasury: 1,
      isDefault: 1,
      tier: 1,
      regimeStatus: 1,
      createdAt: 1,
      membershipMode: 1,
    })
    .sort({ isDefault: -1, name: 1 })
    .toArray();

  const partyIdStrings = parties.map((p) => String(p.sequentialId));
  const frontiers = includeFrontier ? await getPartyFrontiers(db, countryId, partyIdStrings) : null;

  const leaderIds = parties
    .flatMap((p) => [p.chairId, p.viceChairId, p.treasurerId])
    .filter((id): id is ObjectId => id !== null);

  const orgAggPromise = includeOrg
    ? statePartyOrgCollection(db)
        .aggregate<{ _id: string; totalOrg: number }>([
          {
            $match: {
              countryId,
              partyId: { $in: partyIdStrings },
              organization: { $gt: 0 },
            },
          },
          { $group: { _id: "$partyId", totalOrg: { $sum: "$organization" } } },
        ])
        .toArray()
    : Promise.resolve([]);

  const [leaders, nppAgg, orgAgg, partyMembers, orgByRegion] = await Promise.all([
    charactersCollection(db)
      .find(
        { _id: { $in: leaderIds } },
        {
          projection: {
            _id: 1,
            sequentialId: 1,
            name: 1,
            avatarUrl: 1,
            borderKey: 1,
            tintColor: 1,
          },
        }
      )
      .toArray(),
    nppsCollection<Document>(db)
      .aggregate<{ _id: string; count: number }>([
        {
          $match: {
            party: { $in: partyIdStrings },
            retiredAt: null,
            countryId,
          },
        },
        { $group: { _id: "$party", count: { $sum: 1 } } },
      ])
      .toArray(),
    orgAggPromise,
    charactersCollection(db)
      .find(
        { party: { $in: partyIdStrings }, countryId },
        { projection: { _id: 1, party: 1, userId: 1 } }
      )
      .toArray(),
    includeRegionalOrg
      ? loadPartyOrganizationByRegion(db, countryId, partyIdStrings)
      : Promise.resolve(new Map<string, Record<string, number>>()),
  ]);

  const memberUsers = partyMembers.length
    ? await usersCollection<Document>(db)
        .find(
          {
            _id: {
              $in: [...new Set(partyMembers.map((c) => c.userId.toString()))].map(
                (id) => new ObjectId(id)
              ),
            },
          },
          { projection: { _id: 1, isBanned: 1, lastActivity: 1, createdAt: 1 } }
        )
        .toArray()
    : [];
  const playerCountMap = countDisplayedPartyPlayers(
    partyMembers,
    new Map(memberUsers.map((u) => [u._id.toString(), u as PartyPlayerUser])),
    new Date()
  );

  const nppCountMap = new Map(nppAgg.map((r) => [r._id, r.count]));
  const leaderMap = new Map(
    leaders.map((l) => [
      l._id.toString(),
      {
        id: l._id.toString(),
        sequentialId: l.sequentialId,
        name: l.name,
        avatarUrl: l.avatarUrl,
        borderKey: l.borderKey,
        tintColor: l.tintColor,
      },
    ])
  );

  const formattedParties: CountryPartyListItem[] = parties.map((party) => {
    const partyIdStr = String(party.sequentialId);
    const playerCount = playerCountMap.get(partyIdStr) ?? 0;
    const nppCount = nppCountMap.get(partyIdStr) ?? 0;
    return {
      id: partyIdStr,
      ...(includeRegionalOrg ? { organizationByRegion: orgByRegion.get(partyIdStr) ?? {} } : {}),
      ...(frontiers
        ? {
            frontierRegions: frontiers.get(partyIdStr),
            membershipMode: party.membershipMode ?? "open",
          }
        : {}),
      objectId: party._id.toString(),
      sequentialId: party.sequentialId,
      countryId: party.countryId,
      name: party.name,
      abbreviation: party.abbreviation,
      color: getPartyHex(partyIdStr, party.color),
      discordInviteUrl: party.discordInviteUrl ?? null,
      economicPosition: party.economicPosition,
      socialPosition: party.socialPosition,
      chair: party.chairId ? leaderMap.get(party.chairId.toString()) || null : null,
      viceChair: party.viceChairId ? leaderMap.get(party.viceChairId.toString()) || null : null,
      treasurer: party.treasurerId ? leaderMap.get(party.treasurerId.toString()) || null : null,
      leadershipTitles: party.leadershipTitles,
      treasury: party.treasury ?? 0,
      memberCount: playerCount + nppCount,
      playerCount,
      nppCount,
      isDefault: party.isDefault,
      tier: resolvePartyTier(party),
      regimeStatus: party.regimeStatus ?? null,
      createdAt: party.createdAt.toISOString(),
    };
  });

  if (!includeOrg) {
    return { parties: formattedParties };
  }

  const orgMap = new Map(orgAgg.map((row) => [row._id, row.totalOrg]));
  const orgParties: CountryPartyOrgItem[] = parties
    .map((party) => {
      const id = String(party.sequentialId);
      return {
        id,
        name: party.name,
        abbreviation: party.abbreviation,
        color: getPartyHex(id, party.color),
        totalOrg: orgMap.get(id) ?? 0,
      };
    })
    .filter((party) => party.totalOrg > 0)
    .sort((a, b) => b.totalOrg - a.totalOrg);

  return { parties: formattedParties, orgParties };
}
