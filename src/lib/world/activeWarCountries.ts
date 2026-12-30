/**
 * Batched loader returning every country/entity currently involved in an active
 * conflict so the /world globe can draw distinct war borders for player and
 * non-player belligerents.
 */
import type { Db } from "mongodb";
import { listActiveConflicts } from "@/lib/db/collections/conflicts";

export async function loadActiveWarCountryIds(db: Db): Promise<string[]> {
  const conflicts = await listActiveConflicts(db);
  const ids = new Set<string>();
  for (const conflict of conflicts) {
    if (conflict.hostCountry) ids.add(conflict.hostCountry);
    for (const country of conflict.sideA?.countries ?? []) {
      if (country) ids.add(country);
    }
    for (const country of conflict.sideB?.countries ?? []) {
      if (country) ids.add(country);
    }
  }
  return [...ids].sort();
}
