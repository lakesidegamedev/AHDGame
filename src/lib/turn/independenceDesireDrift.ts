/**
 * Independence and Reunification Desire advances once per turn for each sovereignty region.
 * processIndependenceDesireDrift loads shared previews and writes actual movement in one batch.
 */
import type { Db } from "mongodb";
import { withTurnValueSettlement } from "./withTurnValueSettlement";
import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";
import {
  computeIndependenceDesireDriftSnapshot,
  type IndependenceDesireDriftResult,
} from "@/lib/governorOffice/devolution/rules";
import { loadIndependenceDesireSnapshots } from "@/lib/governorOffice/devolution/queries";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
export * from "@/lib/governorOffice/devolution/rules";
export {
  computeIndependenceDesireDriftForRegion,
  loadIndependenceDesireSnapshots,
} from "@/lib/governorOffice/devolution/queries";

export async function processIndependenceDesireDrift(
  db: Db,
  currentTurn: number,
  cadence = 1
): Promise<IndependenceDesireDriftResult | null> {
  const steps = Number.isFinite(cadence) ? Math.max(1, Math.floor(cadence)) : 1;
  const snapshots = await loadIndependenceDesireSnapshots(db);
  return withTurnValueSettlement(db, "independence-desire-drift", currentTurn, async (txDb) => {
    const perRegion = snapshots.map((row) => {
      if (steps === 1) return row;
      let next = row.previous;
      const drivers = {
        policy: 0,
        westminsterPolicy: 0,
        regionalApproval: 0,
        nationalApproval: 0,
        inflation: 0,
        regionalEconomy: 0,
        meanReversion: 0,
      };
      for (let step = 0; step < steps; step++) {
        const drift = computeIndependenceDesireDriftSnapshot({
          previous: next,
          policy: row.policy,
          westminsterPolicy: row.westminsterPolicy,
          ...row.inputs,
        });
        next = drift.next;
        for (const key of Object.keys(drivers) as (keyof typeof drivers)[]) {
          drivers[key] += drift.drivers[key];
        }
      }
      return {
        ...row,
        next,
        delta: Math.round((next - row.previous) * 1_000_000) / 1_000_000,
        drivers,
      };
    });
    if (perRegion.length === 0) return null;
    const now = new Date();
    const writes = perRegion.map(({ stateId, previous, next, delta }) => ({
      updateOne: {
        filter: {
          _id: stateId,
          $or: [
            { "independenceDesire.value": previous },
            { "independenceDesire.value": { $exists: false } },
          ],
        },
        update: { $set: { independenceDesire: { value: next, trend: delta }, lastUpdated: now } },
      },
    }));
    // A PM decision or referendum count may have changed Desire since the read.
    // Leave that newer value intact; the next turn computes a fresh drift.
    const result = await macroMetricsCollection<MacroMetricsDoc>(txDb).bulkWrite(writes);
    return { regionsProcessed: result.matchedCount, perRegion };
  });
}
