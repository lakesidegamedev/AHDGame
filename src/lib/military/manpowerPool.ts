import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import {
  getNationalManpowerCollection,
  setNationalManpower,
} from "@/lib/db/collections/nationalManpower";
import { resolveConscriptionStanceFor } from "@/lib/military/conscriptionLaw";
import { manpowerCeiling, initialManpowerPool } from "@/lib/military/manpower";
import { statesCollection } from "@/lib/db/repositories/states";
import { logger } from "@/lib/observability/logger";

async function populationOf(db: Db, countryId: string): Promise<number> {
  const states = await statesCollection<{ population?: number }>(db)
    .find({ countryId: countryId as CountryId })
    .toArray();
  return states.reduce((a, s) => a + (s.population ?? 0), 0);
}

/**
 * `mode` is written explicitly wherever this module upserts: NationalManpower
 * REQUIRES it, and a document created with only `{ countryId, pool }` violates
 * its own type — after which `applyReinforcement` reads `mode: undefined`, skips
 * its "off" branch and lands on trained-rate behaviour by accident rather than
 * by decision.
 */
async function ceilingFor(db: Db, countryId: string): Promise<number> {
  const stance = await resolveConscriptionStanceFor(db, countryId);
  return manpowerCeiling(await populationOf(db, countryId), stance.poolMult);
}

/**
 * The nation's pool and ceiling, healing a missing document in place.
 *
 * `getNationalManpower` returns `pool: 0` when no document exists, which would
 * leave every newly-enabled country unable to recruit until the per-turn
 * reinforcement flow first ran. Healing mirrors how `treasuryTurn` heals a null
 * `treasuryBalance`, and logs the gap.
 *
 * Heals to `initialManpowerPool` — the SAME value `seedNationalManpower` writes
 * at world creation — not to the ceiling. Both call one helper so a fresh world
 * and a healed legacy world cannot start four times apart.
 *
 * `ceiling` is null on the existing-doc path, where it is computed lazily.
 */
export async function ensureManpowerPool(
  db: Db,
  countryId: string
): Promise<{ pool: number; ceiling: number | null }> {
  const existing = await getNationalManpowerCollection(db).findOne({
    countryId: countryId as CountryId,
  });

  if (existing) {
    // `applyReinforcement` upserts `{ pool }` alone (reinforcement.ts:34), so on
    // a live world most documents already exist WITHOUT `mode`. Heal that in
    // place: a missing mode makes applyReinforcement skip its "off" branch and
    // land on trained-rate behaviour by accident rather than by decision.
    // (This spec does not merely avoid ADDING mode-less docs — it fixes them.)
    if (existing.mode == null) {
      await setNationalManpower(db, countryId, { mode: "trained" });
    }
    // Ceiling is computed lazily — the recruit path only needs `pool`, and
    // resolving it costs a legislation read plus a full states scan.
    return { pool: existing.pool, ceiling: null };
  }

  const stance = await resolveConscriptionStanceFor(db, countryId);
  const population = await populationOf(db, countryId);
  const ceiling = manpowerCeiling(population, stance.poolMult);
  const pool = initialManpowerPool(population, stance.poolMult);
  logger.warn(
    "manpowerPool",
    `${countryId} had no nationalManpower doc; initializing pool to ${pool} ` +
      `(25% of the ${ceiling} ceiling, matching seedNationalManpower).`
  );
  await setNationalManpower(db, countryId, { pool, mode: "trained" });
  return { pool, ceiling };
}

/** Guarded draw. False when the pool was short — caller must not proceed. */
export async function drawManpower(db: Db, countryId: string, men: number): Promise<boolean> {
  if (!Number.isSafeInteger(men) || men <= 0) return false;
  const res = await getNationalManpowerCollection(db).updateOne(
    { countryId: countryId as CountryId, pool: { $gte: men } },
    { $inc: { pool: -men } }
  );
  return res.modifiedCount > 0;
}

/** A single capped addition preserves intervening draws and any existing excess. */
export async function returnManpower(db: Db, countryId: string, men: number): Promise<void> {
  if (!Number.isSafeInteger(men) || men <= 0) return;
  const { ceiling: known } = await ensureManpowerPool(db, countryId);
  const ceiling = known ?? (await ceilingFor(db, countryId));
  await getNationalManpowerCollection(db).updateOne(
    { countryId: countryId as CountryId, pool: { $lt: ceiling } },
    [{ $set: { pool: { $min: [ceiling, { $add: ["$pool", men] }] } } }]
  );
}
