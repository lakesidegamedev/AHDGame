import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { Caucus } from "@/lib/db/types/caucus";
import { caucusesCollection } from "@/lib/db/repositories/caucuses";
import { caucusPolicyPositionsCollection } from "@/lib/db/repositories/caucusPolicyPositions";
import { charactersCollection } from "@/lib/db/repositories/characters";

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
      })
    | null;
}

export async function loadPublicCaucusOverview(
  db: Db,
  countryId: CountryId,
  partyId: string,
  slug: string | null
): Promise<PublicCaucusOverview> {
  const rows = await caucusesCollection(db)
    .find({ countryId, partyId, disbandedAt: null })
    .project<
      Pick<
        Caucus,
        "_id" | "slug" | "previousSlugs" | "name" | "logoUrl" | "chairId" | "viceChairId"
      >
    >({
      slug: 1,
      previousSlugs: 1,
      name: 1,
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
  const names = new Map(leaders.map((leader) => [String(leader._id), leader.name]));
  return {
    caucuses,
    selected: {
      ...toSummary(selected),
      chairName: names.get(String(selected.chairId)) ?? null,
      viceChairName: names.get(String(selected.viceChairId)) ?? null,
      positions: positions.map(({ _id, topic, stance }) => ({ id: String(_id), topic, stance })),
    },
  };
}
