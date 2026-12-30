/**
 * Live count of active (non-retired) player characters per country.
 * Shared across /world and /create-character so both show identical figures.
 */
import type { Db } from "mongodb";
import { charactersCollection } from "@/lib/db/repositories/characters";

export async function loadCountryPlayerCounts(db: Db): Promise<Record<string, number>> {
  const rows = await charactersCollection(db)
    .aggregate<{ _id: string | null; count: number }>([
      { $match: { retiredAt: { $exists: false } } },
      { $group: { _id: "$countryId", count: { $sum: 1 } } },
    ])
    .toArray();
  const counts: Record<string, number> = {};
  for (const row of rows) {
    if (row._id) counts[row._id] = row.count;
  }
  return counts;
}
