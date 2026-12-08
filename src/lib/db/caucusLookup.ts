import type { Db } from "mongodb";
import type { Caucus, CaucusMembership, CaucusPolicyPosition } from "@/lib/db/types/caucus";
import type { CountryId } from "@/lib/constants/countries";
import { caucusesCollection } from "@/lib/db/repositories/caucuses";
import { caucusMembershipsCollection } from "@/lib/db/repositories/caucusMemberships";
import { caucusPolicyPositionsCollection } from "@/lib/db/repositories/caucusPolicyPositions";

/**
 * Normalise a chair-authored caucus name into a URL slug. Lowercased, ASCII
 * letters/digits/dashes only, collapsed dashes, trimmed. Empty inputs and
 * inputs that yield an empty slug throw — callers should validate first.
 */
export function normaliseCaucusSlug(input: string): string {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) throw new Error("Caucus slug cannot be empty");
  const slug = trimmed
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  if (!slug) throw new Error(`Cannot derive slug from "${input}"`);
  return slug;
}

/**
 * Strip `slug` from the `previousSlugs` array of any OTHER caucus in the same
 * party that still claims it. Call whenever a slug is claimed by a new owner
 * (founding or renaming a caucus) so the `findCaucusBySlug` resolver cannot
 * redirect to a stale caucus. Returns the number of documents modified.
 */
export async function reclaimSlug(
  db: Db,
  countryId: CountryId,
  partyId: string,
  slug: string,
  newOwnerCaucusId: import("mongodb").ObjectId | null
): Promise<number> {
  const filter: Record<string, unknown> = {
    countryId,
    partyId,
    previousSlugs: slug,
  };
  if (newOwnerCaucusId) {
    filter._id = { $ne: newOwnerCaucusId };
  }
  const result = await caucusesCollection(db).updateMany(filter, {
    $pull: { previousSlugs: slug },
    $set: { updatedAt: new Date() },
  });
  return result.modifiedCount;
}

/**
 * Result of resolving a caucus by slug. When the caller's slug matched a
 * previous (renamed-away) slug, `isRedirect` is true and `caucus.slug` holds the
 * current canonical slug — route handlers should surface that to the client so
 * URLs can be rewritten.
 */
export interface CaucusSlugResolution {
  caucus: Caucus;
  isRedirect: boolean;
}

/**
 * Look up a caucus by slug (current OR previous) within a (countryId, partyId).
 * Returns null if no caucus claims the slug.
 *
 * Current `slug` matches win over `previousSlugs` matches (flagged as redirect).
 * Write paths must wipe a slug from other caucuses' `previousSlugs` whenever a
 * new owner claims it; that invariant keeps this lookup unambiguous.
 */
export async function findCaucusBySlug(
  db: Db,
  countryId: CountryId,
  partyId: string,
  slug: string
): Promise<CaucusSlugResolution | null> {
  const collection = caucusesCollection(db);

  const current = await collection.findOne({
    countryId,
    partyId,
    slug,
    disbandedAt: null,
  });
  if (current) return { caucus: current, isRedirect: false };

  const renamed = await collection.findOne({
    countryId,
    partyId,
    previousSlugs: slug,
    disbandedAt: null,
  });
  if (renamed) return { caucus: renamed, isRedirect: true };

  return null;
}

/** List all active caucuses belonging to a party, in name order. */
export async function listCaucusesForParty(
  db: Db,
  countryId: CountryId,
  partyId: string
): Promise<Caucus[]> {
  return caucusesCollection(db)
    .find({ countryId, partyId, disbandedAt: null })
    .sort({ name: 1 })
    .toArray();
}

/** List policy positions for a caucus, ordered by sortOrder then createdAt. */
export async function listCaucusPositions(
  db: Db,
  caucusId: import("mongodb").ObjectId
): Promise<CaucusPolicyPosition[]> {
  return caucusPolicyPositionsCollection(db)
    .find({ caucusId })
    .sort({ sortOrder: 1, createdAt: 1 })
    .toArray();
}

/** List active memberships for a caucus, optionally filtered by member type. */
export async function listCaucusMemberships(
  db: Db,
  caucusId: import("mongodb").ObjectId,
  memberType?: "character" | "npp"
): Promise<CaucusMembership[]> {
  const query: Record<string, unknown> = { caucusId, status: "active" };
  if (memberType) query.memberType = memberType;
  return caucusMembershipsCollection(db).find(query).sort({ joinedAt: 1 }).toArray();
}

/** Count active memberships for a caucus, split by member type. */
export async function countCaucusMembers(
  db: Db,
  caucusId: import("mongodb").ObjectId
): Promise<{ players: number; npps: number; total: number }> {
  const map = await countCaucusMembersByIds(db, [caucusId]);
  return map.get(caucusId.toString()) ?? { players: 0, npps: 0, total: 0 };
}

/** Batch-count active memberships for multiple caucuses in a single aggregation. */
export async function countCaucusMembersByIds(
  db: Db,
  caucusIds: import("mongodb").ObjectId[]
): Promise<Map<string, { players: number; npps: number; total: number }>> {
  const result = new Map<string, { players: number; npps: number; total: number }>();
  if (caucusIds.length === 0) return result;
  for (const id of caucusIds) {
    result.set(id.toString(), { players: 0, npps: 0, total: 0 });
  }
  const rows = await caucusMembershipsCollection(db)
    .aggregate<{
      _id: { caucusId: import("mongodb").ObjectId; memberType: "character" | "npp" };
      count: number;
    }>([
      { $match: { caucusId: { $in: caucusIds }, status: "active" } },
      { $group: { _id: { caucusId: "$caucusId", memberType: "$memberType" }, count: { $sum: 1 } } },
    ])
    .toArray();
  for (const row of rows) {
    const key = row._id.caucusId.toString();
    const entry = result.get(key) ?? { players: 0, npps: 0, total: 0 };
    if (row._id.memberType === "character") entry.players = row.count;
    else if (row._id.memberType === "npp") entry.npps = row.count;
    entry.total = entry.players + entry.npps;
    result.set(key, entry);
  }
  return result;
}
