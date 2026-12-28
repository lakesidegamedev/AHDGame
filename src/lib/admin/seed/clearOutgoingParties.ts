import type { Db, Document } from "mongodb";
import { loadResetPartySeedCatalog } from "@/lib/admin/resetPartySeedCatalog";
import { countersCollection } from "@/lib/db/repositories/counters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { realignPartyCountersToExisting } from "@/lib/db/sequentialId";
import { presetMismatchedPartyNames } from "@/lib/seeds/ensureDefaultParties";

/**
 * Remove the outgoing world's parties before the new world seeds its own.
 *
 * Finalize also removes them, but only after the country seeders have run. By
 * then a country whose parties all changed has numbered its new ruling party
 * after the old ones, while its regional branches are filed under party 1.
 * Default parties that exist in both worlds stay, with their numbers.
 *
 * @returns how many player-founded parties were removed
 */
export async function clearOutgoingParties(db: Db, preset: string): Promise<number> {
  const parties = politicalPartiesCollection<Document>(db);
  const custom = await parties.deleteMany({ isDefault: { $ne: true } });

  const catalog = await loadResetPartySeedCatalog();
  // Every country may keep a fallback roster here; finalize applies the
  // stricter rule once the new world's countries are registered.
  const everyCountry = new Set<string>(catalog.map((seed) => seed.countryId));
  const outgoing = presetMismatchedPartyNames(catalog, preset, everyCountry);
  if (outgoing.length > 0) {
    await parties.deleteMany({
      $or: outgoing.map(({ countryId, name }) => ({ countryId, name, isDefault: true })),
    });
  }

  // A country with no party left starts again from 1.
  const remaining = await parties.distinct("countryId");
  const kept = remaining.map((countryId) => `party_${String(countryId)}`);
  const counters = await countersCollection(db)
    .find({}, { projection: { _id: 1 } })
    .toArray();
  const stale = counters
    .map((counter) => String(counter._id))
    .filter((id) => id.startsWith("party_") && !kept.includes(id));
  if (stale.length > 0) await countersCollection(db).deleteMany({ _id: { $in: stale } });
  await realignPartyCountersToExisting(db);
  return custom.deletedCount ?? 0;
}
