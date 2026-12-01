import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { Caucus } from "@/lib/db/types/caucus";
import { caucusesCollection } from "@/lib/db/repositories/caucuses";
import { caucusPolicyPositionsCollection } from "@/lib/db/repositories/caucusPolicyPositions";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { usersCollection } from "@/lib/db/repositories/users";
import { caucusMembershipsCollection } from "@/lib/db/repositories/caucusMemberships";
import { isDisplayedPartyPlayer } from "@/lib/parties/rules/displayedPlayers";

export interface PublicCaucusSummary {
  slug: string;
  name: string;
  logoUrl: string | null;
}

export interface PublicCaucusOverview {
  caucuses: PublicCaucusSummary[];
  selected:
    | (PublicCaucusSummary & {
        chairName: string | null;
        viceChairName: string | null;
        positions: Array<{ id: string; topic: string; stance: string }>;
        description: string;
        counts: { players: number; npps: number; total: number; alignedTotal: number };
        members: Array<{
          id: string;
          name: string;
          sequentialId: number | null;
          isNPP: boolean;
        }> | null;
      })
    | null;
}

export async function loadPublicCaucusOverview(
  db: Db,
  countryId: CountryId,
  partyId: string,
  slug: string | null,
  includeMembers = false
): Promise<PublicCaucusOverview> {
  const rows = await caucusesCollection(db)
    .find({ countryId, partyId, disbandedAt: null })
    .project<
      Pick<
        Caucus,
        | "_id"
        | "slug"
        | "previousSlugs"
        | "name"
        | "description"
        | "logoUrl"
        | "chairId"
        | "viceChairId"
      >
    >({
      slug: 1,
      previousSlugs: 1,
      name: 1,
      description: 1,
      logoUrl: 1,
      chairId: 1,
      viceChairId: 1,
    })
    .sort({ name: 1, slug: 1 })
    .toArray();
  const toSummary = (row: (typeof rows)[number]): PublicCaucusSummary => ({
    slug: row.slug,
    name: row.name,
    logoUrl: row.logoUrl ?? null,
  });
  const caucuses = rows.map(toSummary);
  const selected = slug
    ? (rows.find((row) => row.slug === slug) ??
      rows.find((row) => row.previousSlugs?.includes(slug)))
    : null;
  if (!selected) return { caucuses, selected: null };
  const leaderIds = [selected.chairId, selected.viceChairId].filter(
    (id): id is ObjectId => id != null
  );
  const [leaders, positions] = await Promise.all([
    leaderIds.length
      ? charactersCollection(db)
          .find({ _id: { $in: leaderIds } }, { projection: { name: 1 } })
          .toArray()
      : [],
    caucusPolicyPositionsCollection(db)
      .find({ caucusId: selected._id }, { projection: { topic: 1, stance: 1 } })
      .sort({ sortOrder: 1, createdAt: 1 })
      .toArray(),
  ]);
  const memberships = await caucusMembershipsCollection(db)
    .find(
      { countryId, partyId, status: "active", caucusId: { $in: rows.map((row) => row._id) } },
      { projection: { caucusId: 1, memberId: 1, memberType: 1 } }
    )
    .toArray();
  const charIds = memberships
    .filter((row) => row.memberType === "character")
    .map((row) => row.memberId);
  const nppIds = memberships.filter((row) => row.memberType === "npp").map((row) => row.memberId);
  const [characters, npps] = await Promise.all([
    charIds.length
      ? charactersCollection(db)
          .find(
            { _id: { $in: charIds }, countryId, party: partyId },
            { projection: { name: 1, sequentialId: 1, factionId: 1, userId: 1 } }
          )
          .toArray()
      : [],
    nppIds.length
      ? nppsCollection(db)
          .find(
            { _id: { $in: nppIds }, countryId, party: partyId, retiredAt: null },
            { projection: { name: 1, sequentialId: 1, factionId: 1 } }
          )
          .toArray()
      : [],
  ]);
  const users = characters.length
    ? await usersCollection(db)
        .find(
          { _id: { $in: characters.map((c) => c.userId) } },
          { projection: { isBanned: 1, lastActivity: 1, createdAt: 1 } }
        )
        .toArray()
    : [];
  const usersById = new Map(users.map((user) => [String(user._id), user]));
  const now = new Date();
  const people = new Map<
    string,
    {
      _id: ObjectId;
      name: string;
      sequentialId?: number;
      factionId?: ObjectId | null;
      isNPP: boolean;
    }
  >([
    ...characters
      .filter((c) => c.userId && isDisplayedPartyPlayer(usersById.get(String(c.userId)), now))
      .map((c) => [`character:${c._id}`, { ...c, isNPP: false }] as const),
    ...npps.map((n) => [`npp:${n._id}`, { ...n, isNPP: true }] as const),
  ]);
  const seen = new Set<string>();
  const active = memberships.flatMap((membership) => {
    const key = `${membership.memberType}:${membership.memberId}`;
    const person = people.get(key);
    if (!person || seen.has(key) || !person.factionId?.equals(membership.caucusId)) return [];
    seen.add(key);
    return [{ caucusId: String(membership.caucusId), person }];
  });
  const selectedPeople = active
    .filter((row) => row.caucusId === String(selected._id))
    .map((row) => row.person);
  const players = selectedPeople.filter((person) => !person.isNPP).length;
  const names = new Map(leaders.map((leader) => [String(leader._id), leader.name]));
  return {
    caucuses,
    selected: {
      ...toSummary(selected),
      description: selected.description ?? "",
      counts: {
        players,
        npps: selectedPeople.length - players,
        total: selectedPeople.length,
        alignedTotal: active.length,
      },
      members: includeMembers
        ? selectedPeople
            .map((person) => ({
              id: String(person._id),
              name: person.name,
              sequentialId: person.sequentialId ?? null,
              isNPP: person.isNPP,
            }))
            .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
        : null,
      chairName: names.get(String(selected.chairId)) ?? null,
      viceChairName: names.get(String(selected.viceChairId)) ?? null,
      positions: positions.map(({ _id, topic, stance }) => ({ id: String(_id), topic, stance })),
    },
  };
}
