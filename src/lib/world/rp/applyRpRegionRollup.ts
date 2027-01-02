/**
 * Batched DB shell that collapses seeded full-resolution country data into
 * the 28 RP macro-regions and purges full-sim rows for CA, PL, and SE.
 * Called once in seedAllCountryData when regionMode === "rp".
 */
import type { AnyBulkWriteOperation, Db, Document } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stateBaselinesCollection } from "@/lib/db/repositories/stateBaselines";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { stateMetricsCollection } from "@/lib/db/repositories/stateMetrics";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { stateRegistrationPoolCollection } from "@/lib/db/repositories/stateRegistrationPool";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import { statesCollection } from "@/lib/db/repositories/states";
import { stateSectorSpecializationsCollection } from "@/lib/db/repositories/stateSectorSpecializations";
import type { State } from "@/lib/db/types/state";
import type { StateDemographicTurnout } from "@/lib/db/types/stateDemographicTurnout";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { StateRegistrationPool } from "@/lib/db/types/stateRegistrationPool";
import type { StateResourceCapacity } from "@/lib/db/types/stateResourceCapacity";
import type { StateResourceCapacityEntry } from "@/lib/seeds/reference/stateResourceCapacity";
import {
  RP_ACTIVE_COUNTRIES,
  RP_DEMOTED_TO_BACKGROUND,
  isRpRegionId,
  rpRegionsForCountry,
} from "./rpModeManifest";
import {
  rollupBaselinesForRp,
  rollupDemographicsForRp,
  rollupMetricsForRp,
  rollupPartyOrgForRp,
  rollupRegistrationPoolsForRp,
  rollupResourceCapacityForRp,
  rollupStatesForRp,
} from "./rpRegionRollup";

export interface ApplyRpRegionRollupResult {
  demotedCountriesPurged: number;
  countriesRolledUp: string[];
  statesBefore: number;
  statesAfter: number;
  macroMetricsWritten: number;
  stateMetricsWritten: number;
  baselinesWritten: number;
  demographicsWritten: number;
  partyOrgsWritten: number;
  registrationPoolsWritten: number;
  resourceCapacitiesWritten: number;
}

/**
 * Purge demoted background nations (CA, PL, SE) from full-sim regional
 * collections and collapse every active country with non-RP source states into
 * its authored RP macro-regions using batched reads and bulkWrite.
 */
export async function applyRpRegionRollup(
  db: Db,
  log: (msg: string) => void = () => {}
): Promise<ApplyRpRegionRollupResult> {
  const now = new Date();
  const demotedIds = [...RP_DEMOTED_TO_BACKGROUND] as CountryId[];
  const activeIds = [...RP_ACTIVE_COUNTRIES] as CountryId[];

  const [
    allActiveStates,
    allMacroMetrics,
    allStateMetrics,
    allDemographics,
    allTurnouts,
    allPartyOrgs,
    allPools,
    allCapacities,
  ] = await Promise.all([
    statesCollection(db)
      .find({ countryId: { $in: activeIds } })
      .toArray(),
    macroMetricsCollection(db)
      .find({ countryId: { $in: activeIds as string[] } })
      .toArray(),
    stateMetricsCollection(db)
      .find({ countryId: { $in: activeIds as string[] } })
      .toArray(),
    stateDemographicsCollection(db)
      .find({ countryId: { $in: activeIds } })
      .toArray(),
    stateDemographicTurnoutCollection(db)
      .find({ countryId: { $in: activeIds } })
      .toArray(),
    statePartyOrgCollection(db)
      .find({ countryId: { $in: activeIds } })
      .toArray(),
    stateRegistrationPoolCollection(db)
      .find({ countryId: { $in: activeIds } })
      .toArray(),
    stateResourceCapacityCollection(db)
      .find({ countryId: { $in: activeIds } })
      .toArray(),
  ]);

  const statesByCountry = new Map<string, State[]>();
  for (const state of allActiveStates) {
    const list = statesByCountry.get(state.countryId) ?? [];
    list.push(state);
    statesByCountry.set(state.countryId, list);
  }

  // Only roll up countries that still have non-RP source states (idempotent).
  const countriesToRollUp: string[] = [];
  const sourceStateIdsToLoadBaselines: string[] = [];
  for (const countryId of activeIds) {
    const states = statesByCountry.get(countryId) ?? [];
    if (states.length === 0) continue;
    const expectedIds = new Set(rpRegionsForCountry(countryId).map((r) => r.id));
    const alreadyRolled =
      states.length === expectedIds.size && states.every((state) => expectedIds.has(state._id));
    if (alreadyRolled) continue;
    countriesToRollUp.push(countryId);
    for (const state of states) {
      if (!isRpRegionId(state._id)) sourceStateIdsToLoadBaselines.push(state._id);
    }
  }

  const allBaselines =
    sourceStateIdsToLoadBaselines.length > 0
      ? await stateBaselinesCollection(db)
          .find({ _id: { $in: sourceStateIdsToLoadBaselines } })
          .toArray()
      : [];

  // Purge full-sim regional collections for demoted background nations first.
  const demotedStateIds = await statesCollection<{ _id: string }>(db)
    .find({ countryId: { $in: demotedIds } }, { projection: { _id: 1 } })
    .toArray()
    .then((rows) => rows.map((row) => row._id));

  await Promise.all([
    statesCollection(db).deleteMany({ countryId: { $in: demotedIds } }),
    stateDemographicsCollection(db).deleteMany({ countryId: { $in: demotedIds } }),
    stateDemographicTurnoutCollection(db).deleteMany({ countryId: { $in: demotedIds } }),
    macroMetricsCollection(db).deleteMany({ countryId: { $in: demotedIds as string[] } }),
    stateMetricsCollection(db).deleteMany({ countryId: { $in: demotedIds as string[] } }),
    statePartyOrgCollection(db).deleteMany({ countryId: { $in: demotedIds } }),
    stateRegistrationPoolCollection(db).deleteMany({ countryId: { $in: demotedIds } }),
    stateResourceCapacityCollection(db).deleteMany({ countryId: { $in: demotedIds } }),
    stateSectorSpecializationsCollection(db).deleteMany({
      countryId: { $in: demotedIds as string[] },
    }),
    stateBudgetsCollection<Document>(db).deleteMany({
      $or: [
        { countryId: { $in: demotedIds } },
        ...(demotedStateIds.length > 0 ? [{ stateId: { $in: demotedStateIds } }] : []),
      ],
    }),
    statePoliciesCollection<Document>(db).deleteMany({
      scope: "state",
      $or: [
        { countryId: { $in: demotedIds } },
        ...(demotedStateIds.length > 0 ? [{ stateId: { $in: demotedStateIds } }] : []),
      ],
    }),
    demotedStateIds.length > 0
      ? stateBaselinesCollection(db).deleteMany({ _id: { $in: demotedStateIds } })
      : Promise.resolve(),
  ]);

  if (countriesToRollUp.length === 0) {
    log(
      `applyRpRegionRollup: purged ${demotedIds.length} demoted nation(s); all active countries already rolled up`
    );
    return {
      demotedCountriesPurged: demotedIds.length,
      countriesRolledUp: [],
      statesBefore: allActiveStates.length,
      statesAfter: allActiveStates.length,
      macroMetricsWritten: 0,
      stateMetricsWritten: 0,
      baselinesWritten: 0,
      demographicsWritten: 0,
      partyOrgsWritten: 0,
      registrationPoolsWritten: 0,
      resourceCapacitiesWritten: 0,
    };
  }

  const rollSet = new Set(countriesToRollUp);
  const macroByCountry = new Map<string, typeof allMacroMetrics>();
  for (const doc of allMacroMetrics) {
    if (!doc.countryId || !rollSet.has(doc.countryId)) continue;
    const list = macroByCountry.get(doc.countryId) ?? [];
    list.push(doc);
    macroByCountry.set(doc.countryId, list);
  }
  const stateMetricByCountry = new Map<string, typeof allStateMetrics>();
  for (const doc of allStateMetrics) {
    if (!doc.countryId || !rollSet.has(doc.countryId)) continue;
    const list = stateMetricByCountry.get(doc.countryId) ?? [];
    list.push(doc);
    stateMetricByCountry.set(doc.countryId, list);
  }
  const demoByCountry = new Map<string, typeof allDemographics>();
  for (const doc of allDemographics) {
    if (!rollSet.has(doc.countryId)) continue;
    const list = demoByCountry.get(doc.countryId) ?? [];
    list.push(doc);
    demoByCountry.set(doc.countryId, list);
  }
  const partyOrgByCountry = new Map<string, StatePartyOrg[]>();
  for (const doc of allPartyOrgs) {
    if (!rollSet.has(doc.countryId)) continue;
    const list = partyOrgByCountry.get(doc.countryId) ?? [];
    list.push(doc);
    partyOrgByCountry.set(doc.countryId, list);
  }
  const poolByCountry = new Map<string, StateRegistrationPool[]>();
  for (const doc of allPools) {
    if (!rollSet.has(doc.countryId)) continue;
    const list = poolByCountry.get(doc.countryId) ?? [];
    list.push(doc);
    poolByCountry.set(doc.countryId, list);
  }
  const capacityByCountry = new Map<string, Record<string, StateResourceCapacityEntry>>();
  for (const doc of allCapacities) {
    if (!rollSet.has(doc.countryId)) continue;
    const map = capacityByCountry.get(doc.countryId) ?? {};
    map[`${doc.countryId}:${doc.stateId}`] = {
      countryId: doc.countryId,
      resources: doc.resources,
    };
    capacityByCountry.set(doc.countryId, map);
  }
  const baselineById = new Map(allBaselines.map((doc) => [doc._id, doc]));
  const turnoutCountryIds = new Set(allTurnouts.map((doc) => doc.countryId));

  const stateOps: AnyBulkWriteOperation<State>[] = [];
  const macroOps: AnyBulkWriteOperation<(typeof allMacroMetrics)[number]>[] = [];
  const stateMetricOps: AnyBulkWriteOperation<(typeof allStateMetrics)[number]>[] = [];
  const baselineOps: AnyBulkWriteOperation<(typeof allBaselines)[number]>[] = [];
  const demoOps: AnyBulkWriteOperation<(typeof allDemographics)[number]>[] = [];
  const turnoutOps: AnyBulkWriteOperation<StateDemographicTurnout>[] = [];
  const partyOrgOps: AnyBulkWriteOperation<StatePartyOrg>[] = [];
  const poolOps: AnyBulkWriteOperation<StateRegistrationPool>[] = [];
  const capacityOps: AnyBulkWriteOperation<StateResourceCapacity>[] = [];
  const oldStateIds: string[] = [];
  const oldMacroIds: string[] = [];
  const oldStateMetricIds: string[] = [];
  const oldBaselineIds: string[] = [];
  const oldDemoIds: string[] = [];
  const oldTurnoutIds: string[] = [];
  const oldPartyOrgIds: string[] = [];
  const oldPoolIds: string[] = [];
  const oldCapacityStateIds: string[] = [];

  for (const countryId of countriesToRollUp) {
    const sourceStates = statesByCountry.get(countryId) ?? [];
    const popByState: Record<string, number> = {};
    for (const state of sourceStates) {
      popByState[state._id] = state.population;
      oldStateIds.push(state._id);
    }

    const rolledStates = rollupStatesForRp(countryId, sourceStates);
    for (const doc of rolledStates) {
      stateOps.push({
        replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
      });
    }

    const sourceStateIdSet = new Set(sourceStates.map((state) => state._id));
    const macroDocs = (macroByCountry.get(countryId) ?? []).filter((doc) =>
      sourceStateIdSet.has(doc._id)
    );
    if (macroDocs.length > 0) {
      for (const doc of macroDocs) oldMacroIds.push(doc._id);
      for (const doc of rollupMetricsForRp(countryId, macroDocs, popByState)) {
        macroOps.push({
          replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
        });
      }
    }

    const smDocs = (stateMetricByCountry.get(countryId) ?? []).filter((doc) =>
      sourceStateIdSet.has(doc._id)
    );
    if (smDocs.length > 0) {
      for (const doc of smDocs) oldStateMetricIds.push(doc._id);
      for (const doc of rollupMetricsForRp(countryId, smDocs, popByState)) {
        stateMetricOps.push({
          replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
        });
      }
    }

    const baseDocs = sourceStates
      .map((state) => baselineById.get(state._id))
      .filter((doc): doc is NonNullable<typeof doc> => doc !== undefined);
    if (baseDocs.length > 0) {
      for (const doc of baseDocs) oldBaselineIds.push(doc._id);
      for (const doc of rollupBaselinesForRp(countryId, baseDocs, popByState)) {
        baselineOps.push({
          replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
        });
      }
    }

    const demoDocs = (demoByCountry.get(countryId) ?? []).filter((doc) =>
      sourceStateIdSet.has(doc._id)
    );
    if (demoDocs.length > 0) {
      for (const doc of demoDocs) oldDemoIds.push(doc._id);
      for (const doc of rollupDemographicsForRp(countryId, demoDocs, popByState)) {
        demoOps.push({
          replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
        });
      }
    }

    if (turnoutCountryIds.has(countryId as CountryId)) {
      for (const state of sourceStates) oldTurnoutIds.push(state._id);
      for (const state of rolledStates) {
        turnoutOps.push({
          updateOne: {
            filter: { _id: state._id },
            update: {
              $set: {
                countryId: countryId as CountryId,
                modifiers: {},
                lastDecayApplied: now,
                lastUpdated: now,
              },
            },
            upsert: true,
          },
        });
      }
    }

    const orgDocs = (partyOrgByCountry.get(countryId) ?? []).filter((doc) =>
      sourceStateIdSet.has(doc.stateId)
    );
    if (orgDocs.length > 0) {
      for (const doc of orgDocs) oldPartyOrgIds.push(doc._id);
      for (const doc of rollupPartyOrgForRp(countryId, orgDocs, popByState)) {
        partyOrgOps.push({
          replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
        });
      }
    }

    const poolDocs = (poolByCountry.get(countryId) ?? []).filter((doc) =>
      sourceStateIdSet.has(doc.stateId)
    );
    if (poolDocs.length > 0) {
      for (const doc of poolDocs) oldPoolIds.push(doc._id);
      for (const doc of rollupRegistrationPoolsForRp(countryId, poolDocs, popByState)) {
        poolOps.push({
          replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
        });
      }
    }

    const capMap = capacityByCountry.get(countryId);
    if (capMap && Object.keys(capMap).length > 0) {
      for (const state of sourceStates) oldCapacityStateIds.push(state._id);
      const rolledCaps = rollupResourceCapacityForRp(countryId, capMap);
      for (const [key, entry] of Object.entries(rolledCaps)) {
        const stateId = key.slice(key.indexOf(":") + 1);
        capacityOps.push({
          updateOne: {
            filter: { stateId, countryId: entry.countryId },
            update: {
              $set: {
                stateId,
                countryId: entry.countryId,
                resources: entry.resources,
                updatedAt: now,
              },
            },
            upsert: true,
          },
        });
      }
    }
  }

  // Delete source rows first, then bulk-write macro-region rows in parallel.
  await Promise.all([
    oldStateIds.length > 0
      ? statesCollection(db).deleteMany({ _id: { $in: oldStateIds } })
      : Promise.resolve(),
    oldMacroIds.length > 0
      ? macroMetricsCollection(db).deleteMany({ _id: { $in: oldMacroIds } })
      : Promise.resolve(),
    oldStateMetricIds.length > 0
      ? stateMetricsCollection(db).deleteMany({ _id: { $in: oldStateMetricIds } })
      : Promise.resolve(),
    oldBaselineIds.length > 0
      ? stateBaselinesCollection(db).deleteMany({ _id: { $in: oldBaselineIds } })
      : Promise.resolve(),
    oldDemoIds.length > 0
      ? stateDemographicsCollection(db).deleteMany({ _id: { $in: oldDemoIds } })
      : Promise.resolve(),
    oldTurnoutIds.length > 0
      ? stateDemographicTurnoutCollection(db).deleteMany({ _id: { $in: oldTurnoutIds } })
      : Promise.resolve(),
    oldPartyOrgIds.length > 0
      ? statePartyOrgCollection(db).deleteMany({ _id: { $in: oldPartyOrgIds } })
      : Promise.resolve(),
    oldPoolIds.length > 0
      ? stateRegistrationPoolCollection(db).deleteMany({ _id: { $in: oldPoolIds } })
      : Promise.resolve(),
    oldCapacityStateIds.length > 0
      ? stateResourceCapacityCollection(db).deleteMany({
          stateId: { $in: oldCapacityStateIds },
          countryId: { $in: countriesToRollUp as CountryId[] },
        })
      : Promise.resolve(),
    stateSectorSpecializationsCollection(db).deleteMany({
      countryId: { $in: countriesToRollUp },
      stateId: { $in: oldStateIds },
    }),
    oldStateIds.length > 0
      ? stateBudgetsCollection<Document>(db).deleteMany({ stateId: { $in: oldStateIds } })
      : Promise.resolve(),
    oldStateIds.length > 0
      ? statePoliciesCollection<Document>(db).deleteMany({
          scope: "state",
          stateId: { $in: oldStateIds },
        })
      : Promise.resolve(),
  ]);

  await Promise.all([
    stateOps.length > 0
      ? statesCollection(db).bulkWrite(stateOps, { ordered: false })
      : Promise.resolve(),
    macroOps.length > 0
      ? macroMetricsCollection(db).bulkWrite(macroOps, { ordered: false })
      : Promise.resolve(),
    stateMetricOps.length > 0
      ? stateMetricsCollection(db).bulkWrite(stateMetricOps, { ordered: false })
      : Promise.resolve(),
    baselineOps.length > 0
      ? stateBaselinesCollection(db).bulkWrite(baselineOps, { ordered: false })
      : Promise.resolve(),
    demoOps.length > 0
      ? stateDemographicsCollection(db).bulkWrite(demoOps, { ordered: false })
      : Promise.resolve(),
    turnoutOps.length > 0
      ? stateDemographicTurnoutCollection(db).bulkWrite(turnoutOps, { ordered: false })
      : Promise.resolve(),
    partyOrgOps.length > 0
      ? statePartyOrgCollection(db).bulkWrite(partyOrgOps, { ordered: false })
      : Promise.resolve(),
    poolOps.length > 0
      ? stateRegistrationPoolCollection(db).bulkWrite(poolOps, { ordered: false })
      : Promise.resolve(),
    capacityOps.length > 0
      ? stateResourceCapacityCollection(db).bulkWrite(capacityOps, { ordered: false })
      : Promise.resolve(),
  ]);

  log(
    `applyRpRegionRollup: purged ${demotedIds.length} demoted nation(s), collapsed ${countriesToRollUp.length} countries ` +
      `(${allActiveStates.length} -> ${stateOps.length} active RP regions)`
  );

  return {
    demotedCountriesPurged: demotedIds.length,
    countriesRolledUp: countriesToRollUp,
    statesBefore: allActiveStates.length,
    statesAfter: stateOps.length,
    macroMetricsWritten: macroOps.length,
    stateMetricsWritten: stateMetricOps.length,
    baselinesWritten: baselineOps.length,
    demographicsWritten: demoOps.length,
    partyOrgsWritten: partyOrgOps.length,
    registrationPoolsWritten: poolOps.length,
    resourceCapacitiesWritten: capacityOps.length,
  };
}
