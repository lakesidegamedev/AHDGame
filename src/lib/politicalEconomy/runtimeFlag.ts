import type { Db } from "mongodb";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

/**
 * Resolve whether the integrated Political Economy V2 rules are active for this world.
 * Defaults to false on missing docs or partial mock databases so pre-reset worlds remain unchanged.
 */
export async function isPoliticalEconomyV2Enabled(db: Db): Promise<boolean> {
  try {
    if (!db || typeof (db as { collection?: unknown }).collection !== "function") {
      return false;
    }
    const doc = await gameConfigCollection<{ _id: string; politicalEconomyV2Enabled?: boolean }>(
      db
    ).findOne({ _id: "default" }, { projection: { politicalEconomyV2Enabled: 1 } });
    return doc?.politicalEconomyV2Enabled === true;
  } catch {
    return false;
  }
}
