import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { StateResourceCapacity } from "@/lib/db/types/stateResourceCapacity";
import type { CountryId } from "@/lib/constants/countries";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import {
  getStateResourceCapacity,
  lookupStateResourceCapacity,
  type StateResourceCapacityEntry,
} from "@/lib/seeds/reference/stateResourceCapacity";
import {
  isRpActiveCountry,
  isRpMode,
  rpRegionIdForSource,
  type RegionMode,
} from "@/lib/world/rp/rpModeManifest";
import { rollupResourceCapacityForRp } from "@/lib/world/rp/rpRegionRollup";
import { statesCollection } from "@/lib/db/repositories/states";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import type { Document } from "mongodb";

/**
 * Seed the `stateResourceCapacity` collection.
 *
 * Strategy: every state gets a capacity doc. States listed in the capacity map
 * get their specific ceilings; every other state gets `resources: {}` which
 * caps extraction of every resource to 0. This prevents the
 * extraction-capacity multiplier from defaulting to 1.0 for unlisted states,
 * which would inflate supply and skew commodity margins.
 *
 * Must run AFTER the `states` collection is seeded — it reads state IDs from
 * that collection to ensure full coverage.
 *
 * `preset` is used to zero out resources that didn't yet exist in the era
 * (e.g. Nigeria oil pre-1958, UK North Sea pre-1969).
 */
export async function seedStateResourceCapacity(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  regionMode: RegionMode = "full"
) {
  if (reset) {
    await stateResourceCapacityCollection<Document>(db)
      .drop()
      .catch(() => {});
  }

  const states = await statesCollection<{ _id: string; countryId: CountryId }>(db)
    .find({}, { projection: { _id: 1, countryId: 1 } })
    .toArray();

  if (states.length === 0) {
    log("seedStateResourceCapacity: no states found — run states seed first");
    return;
  }

  const now = new Date();
  let withResources = 0;
  let emptyDefault = 0;

  const capacityMap = getStateResourceCapacity(preset);
  const rpCapacityByCountry = new Map<string, Record<string, StateResourceCapacityEntry>>();
  if (isRpMode(regionMode)) {
    const activeInDb = new Set(states.map((s) => s.countryId).filter(isRpActiveCountry));
    for (const cid of activeInDb) {
      const filtered: Record<string, StateResourceCapacityEntry> = {};
      for (const [key, entry] of Object.entries(capacityMap)) {
        if (entry.countryId !== cid) continue;
        const colonIdx = key.indexOf(":");
        const stateId = colonIdx >= 0 ? key.slice(colonIdx + 1) : key;
        // Skip historical-only keys (for example Cold-War Soviet SSRs on 2027 Russia).
        if (!rpRegionIdForSource(cid, stateId)) continue;
        filtered[key] = entry;
      }
      rpCapacityByCountry.set(cid, rollupResourceCapacityForRp(cid, filtered));
    }
  }
  const republicCapacity =
    preset === "1953-default" || preset === "1979-default"
      ? new Map(
          (await import("@/lib/countries/ru/data/coldWarRepublicPresets"))
            .buildColdWarRepublicPreset(preset)
            .map(({ id, resources }) => [id, resources])
        )
      : new Map();
  const ops: AnyBulkWriteOperation<StateResourceCapacity>[] = [];

  // Create indexes before the upserts: the writes filter on `stateId`,
  // and building the index after would make each upsert a collection scan.
  await stateResourceCapacityCollection<Document>(db)
    .createIndex({ stateId: 1 }, { unique: true })
    .catch(() => {});
  await stateResourceCapacityCollection<Document>(db)
    .createIndex({ countryId: 1 })
    .catch(() => {});

  for (const state of states) {
    // capacityMap is keyed by `${countryId}:${stateId}` so cross-country
    // state-ID collisions (e.g. CN HB / DE HB) can't accidentally route a
    // state to the wrong country's resource budget. The lookup prefers the
    // live owner's key and falls back to a previous owner's (reunification
    // rescopes the region, not the geology); the doc keeps the live owner.
    const rpMap = rpCapacityByCountry.get(state.countryId);
    const entry = rpMap
      ? rpMap[`${state.countryId}:${state._id}`]
      : lookupStateResourceCapacity(capacityMap, state.countryId, state._id);
    const resources =
      (countryHasFeature("ruAdmin", state.countryId)
        ? republicCapacity.get(state._id)
        : undefined) ??
      entry?.resources ??
      {};
    const countryId: CountryId = state.countryId;

    ops.push({
      updateOne: {
        filter: { stateId: state._id },
        update: {
          $set: {
            stateId: state._id,
            countryId,
            resources,
            updatedAt: now,
          },
        },
        upsert: true,
      },
    });

    if (Object.keys(resources).length > 0) withResources++;
    else emptyDefault++;
  }

  if (ops.length > 0) {
    await stateResourceCapacityCollection(db).bulkWrite(ops, { ordered: true });
  }

  log(
    `Seeded ${withResources + emptyDefault} stateResourceCapacity docs ` +
      `(${withResources} with capacity, ${emptyDefault} empty default)`
  );
}
