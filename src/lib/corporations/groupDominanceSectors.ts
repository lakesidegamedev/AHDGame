/**
 * Control-group capacity for the NPP build toll. One pass per turn: every
 * corporation resolved to its control group, every sector converted to a
 * dominance sector, then looked up per corporation. Only built once
 * `gameConfig.groupSizeCostsStage` reaches the group toll stage.
 */
import type { Db } from "mongodb";
import type { CorporateSector, Corporation } from "@/lib/db/types/corporation";
import {
  GROUP_DOMINANCE_TOLL_STAGE,
  FIRM_SECTOR_PROJECTION,
  toDominanceSector,
  type FirmSectorRow,
} from "@/lib/corporations/commodityDominanceContext";
import type { CommodityDominanceSector } from "@/lib/corporations/rules/commodityDominance";
import { controlGroupRootByCorpId } from "@/lib/corporations/groups/controlGroups";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

export async function loadGroupDominanceSectorResolver(
  db: Db,
  turn: number,
  preloadedCorporations?: readonly Corporation[],
  preloadedSectors?: readonly CorporateSector[]
): Promise<((corporationId: string) => CommodityDominanceSector[]) | null> {
  const cfg = await gameConfigCollection<{ groupSizeCostsStage?: number }>(db).findOne(
    { _id: "default" as never },
    { projection: { groupSizeCostsStage: 1 } }
  );
  if ((cfg?.groupSizeCostsStage ?? 0) < GROUP_DOMINANCE_TOLL_STAGE) return null;
  const [corps, sectors] = await Promise.all([
    preloadedCorporations
      ? Promise.resolve(preloadedCorporations)
      : corporationsCollection(db)
          .find({}, { projection: { shareholders: 1, totalShares: 1, superShareMultiplier: 1 } })
          .toArray(),
    preloadedSectors
      ? Promise.resolve(preloadedSectors)
      : corporateSectorsCollection(db)
          .find({}, { projection: { ...FIRM_SECTOR_PROJECTION, corporationId: 1 } })
          .toArray(),
  ]);
  const rootByCorpId = controlGroupRootByCorpId(corps);
  const bySector = new Map<string, CommodityDominanceSector[]>();
  for (const row of sectors) {
    const corpId = row.corporationId.toString();
    const root = rootByCorpId.get(corpId) ?? corpId;
    const list = bySector.get(root) ?? [];
    list.push(toDominanceSector(row as FirmSectorRow, turn));
    bySector.set(root, list);
  }
  return (corporationId) => bySector.get(rootByCorpId.get(corporationId) ?? corporationId) ?? [];
}
