/**
 * Persisted sector diagnostics. Unknown types are counted at startup so stale
 * sectors can be found before turn processing uses the inert strategy fallback.
 */
import type { Db } from "mongodb";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { logger } from "@/lib/observability/logger";

export async function checkPersistedSectorTypes(db: Db): Promise<void> {
  const unknownTypes = await corporateSectorsCollection(db)
    .aggregate<{ _id: string | null; count: number }>([
      { $match: { sectorType: { $nin: Object.keys(SECTOR_STRATEGIES) } } },
      { $group: { _id: "$sectorType", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ])
    .toArray();

  if (unknownTypes.length > 0) {
    logger.warn("sector-types", "unknown persisted types in corporateSectors", { unknownTypes });
  }
}
