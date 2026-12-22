import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { bargainingCampaignsCollection } from "@/lib/db/repositories/bargainingCampaigns";
import {
  computeStateUnionSignal,
  type StateUnionSignal,
} from "@/lib/elections/rules/unionMobilization";

export {
  computeStateUnionSignal,
  UNION_LABOUR_APPEAL_CAP,
  UNION_TURNOUT_LIFT_CAP,
  unionLabourCandidateMultiplier,
  unionWorkingClassTurnoutBoostByBucket,
  type StateUnionSignal,
} from "@/lib/elections/rules/unionMobilization";

/**
 * Load all active sectors and labour disputes for a country once, returning a
 * map keyed by uppercase stateId.
 */
export async function loadUnionSignalsByCountry(
  db: Db,
  countryId: CountryId
): Promise<Map<string, StateUnionSignal>> {
  const sectorsCol = corporateSectorsCollection(db);
  const campaignsCol = bargainingCampaignsCollection(db);
  if (typeof sectorsCol.find !== "function" || typeof campaignsCol.find !== "function") {
    return new Map();
  }

  const [sectors, disputeCampaigns] = await Promise.all([
    sectorsCol
      .find(
        { countryId, workers: { $gt: 0 } },
        { projection: { _id: 1, stateId: 1, workers: 1, unionization: 1 } }
      )
      .toArray(),
    campaignsCol.find({ countryId, status: "dispute" }, { projection: { sectorIds: 1 } }).toArray(),
  ]);

  const activeDisputeSectorIds = new Set<string>();
  for (const camp of disputeCampaigns) {
    for (const sid of camp.sectorIds ?? []) {
      activeDisputeSectorIds.add(sid.toString());
    }
  }

  const byState = new Map<string, typeof sectors>();
  for (const sector of sectors) {
    const key = sector.stateId?.toUpperCase();
    if (!key) continue;
    const list = byState.get(key) ?? [];
    list.push(sector);
    byState.set(key, list);
  }

  const signals = new Map<string, StateUnionSignal>();
  for (const [stateId, stateSectors] of byState) {
    const signal = computeStateUnionSignal(stateSectors, activeDisputeSectorIds);
    if (signal) signals.set(stateId, signal);
  }
  return signals;
}
