import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { PoliticalParty, StatePartyOrg } from "@/lib/db/types";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";

/**
 * Per-turn validator for `Party.priorityRegion`. Auto-evicts ineligible
 * states from the cluster but does NOT replace them; the cooldown stays in
 * effect until the original 168-turn lockout expires.
 *
 * - lock survives chair turnover (no chairId-based eviction)
 * - states drop out automatically when ineligible
 * - slot stays empty until cooldown expires
 *
 * "Ineligible" for a state still in the cluster:
 *   - no longer present in `statePartyOrg` for this party
 *   - the party's `organization` in that state is `0`
 */
export interface PriorityRegionDecayResult {
  partiesScanned: number;
  partiesWithCluster: number;
  statesEvicted: number;
}

export async function processPriorityRegionDecay(
  injectedDb?: Db
): Promise<PriorityRegionDecayResult> {
  const db = injectedDb ?? (await getDb());

  const result: PriorityRegionDecayResult = {
    partiesScanned: 0,
    partiesWithCluster: 0,
    statesEvicted: 0,
  };

  const parties = await politicalPartiesCollection(db)
    .find({ priorityRegion: { $exists: true } })
    .toArray();
  result.partiesScanned = parties.length;
  if (parties.length === 0) return result;

  const partiesWithClusters = parties.filter((p) => (p.priorityRegion?.stateIds.length ?? 0) > 0);
  result.partiesWithCluster = partiesWithClusters.length;
  if (partiesWithClusters.length === 0) return result;

  const orFilters = partiesWithClusters.map((party) => ({
    countryId: party.countryId,
    partyId: String(party.sequentialId),
    stateId: { $in: party.priorityRegion!.stateIds },
  }));
  const allRows = await statePartyOrgCollection(db).find({ $or: orFilters }).toArray();
  const eligibleByPartyKey = new Map<string, Set<string>>();
  for (const row of allRows) {
    if ((row.organization ?? 0) <= 0) continue;
    const key = `${row.countryId}:${row.partyId}`;
    let set = eligibleByPartyKey.get(key);
    if (!set) {
      set = new Set();
      eligibleByPartyKey.set(key, set);
    }
    set.add(row.stateId);
  }

  const now = new Date();
  const bulkOps = [];
  for (const party of partiesWithClusters) {
    const cluster = party.priorityRegion!;
    const eligible = eligibleByPartyKey.get(`${party.countryId}:${String(party.sequentialId)}`);
    const filtered = cluster.stateIds.filter((id) => eligible?.has(id) ?? false);
    const evicted = cluster.stateIds.length - filtered.length;
    if (evicted === 0) continue;

    result.statesEvicted += evicted;
    bulkOps.push({
      updateOne: {
        filter: { _id: party._id },
        update: {
          $set: {
            "priorityRegion.stateIds": filtered,
            updatedAt: now,
          },
        },
      },
    });
  }
  if (bulkOps.length > 0) {
    await politicalPartiesCollection(db).bulkWrite(bulkOps, { ordered: false });
  }

  return result;
}
