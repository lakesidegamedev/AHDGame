/**
 * Command-economy SOE / plants reconcile.
 *
 * Under plants, Eastern-bloc command countries need state capacity in EVERY
 * sector, but private founding is banned and seeded SOE buckets carried a
 * a duplicate private market that diluted capacity share to ~50%.
 *
 * This pass upserts one SOE corporation plus per-state plants for every
 * sector in {@link commandEconomySoeSectors}, then deletes foreign-held
 * corporate sectors ONLY for the (country, type, state) triples it covers.
 * Never delete what you did not replace: merge survivors keep sectors the
 * seed built no row for.
 *
 * Idempotent. Called from the bootstrap and from the deploy migration for
 * live worlds.
 */

import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { State } from "@/lib/db/types/state";
import type { CountryId } from "@/lib/constants/countries";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { commandEconomySoeSectors, isCommandEconomy } from "@/lib/economy/rules/commandEconomy";
import { getStartingYearForPreset } from "@/lib/constants/turnTime";
import { generateCountryOwnedSeedData } from "@/lib/seeds/reference/budgets";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { NUMERIC_BSON_TYPE } from "@/lib/db/queryHelpers";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { rpRegionIdForSource } from "@/lib/world/rp/rpModeManifest";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

export interface ReconcileCommandEconomySoesResult {
  commandCountries: CountryId[];
  soesCreated: number;
  soesReused: number;
  sectorsUpserted: number;
}

function resolveSeedYear(
  preset: string | undefined,
  gameYear: number | null | undefined
): number | null {
  if (gameYear != null && Number.isFinite(gameYear)) return gameYear;
  if (!preset) return null;
  try {
    return getStartingYearForPreset(preset);
  } catch {
    const parsed = parseInt(preset.slice(0, 4), 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
}

/**
 * Ensure full SOE plant coverage for fully-command countries.
 */
export async function reconcileCommandEconomySoes(
  db: Db,
  opts: { dryRun?: boolean; preset?: string; log?: (msg: string) => void } = {}
): Promise<ReconcileCommandEconomySoesResult> {
  const { dryRun = false, log = () => {} } = opts;

  const empty: ReconcileCommandEconomySoesResult = {
    commandCountries: [],
    soesCreated: 0,
    soesReused: 0,
    sectorsUpserted: 0,
  };

  const [gameConfig, gameState, presetFromDb] = await Promise.all([
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { commandEconomyEnabled: 1 } }
    ),
    gameStateCollection<{ _id: string; currentYear?: number; regionMode?: "full" | "rp" }>(
      db
    ).findOne({ _id: "current" }, { projection: { currentYear: 1, regionMode: 1 } }),
    opts.preset ? Promise.resolve(opts.preset) : loadWorldPreset(db),
  ]);

  const enabled = gameConfig?.commandEconomyEnabled === true;
  if (!enabled) {
    log("reconcileCommandEconomySoes: commandEconomyEnabled off — no-op");
    return empty;
  }

  const preset = opts.preset ?? presetFromDb;
  const year = resolveSeedYear(preset, gameState?.currentYear ?? null);
  const isRpMode = gameState?.regionMode === "rp";
  const remapStateId = (countryId: string, stateId: string) =>
    isRpMode ? (rpRegionIdForSource(countryId, stateId) ?? stateId) : stateId;

  const states = await statesCollection(db)
    .find({ _id: { $not: /^NATIONAL_/ } })
    .project<Pick<State, "_id" | "countryId" | "population" | "gdp">>({
      countryId: 1,
      population: 1,
      gdp: 1,
    })
    .toArray();

  const countryIds = [...new Set(states.map((s) => s.countryId as CountryId))];
  const commandCountries = countryIds.filter(
    (id) => isCommandEconomy(id, year, true) && commandEconomySoeSectors(id).length > 0
  );

  if (commandCountries.length === 0) {
    log("reconcileCommandEconomySoes: no command-band SOE countries");
    return empty;
  }

  const statesForSeed = states
    .filter((s) => commandCountries.includes(s.countryId as CountryId))
    .map((s) => ({
      id: s._id as string,
      population: s.population,
      gdp: s.gdp,
      countryId: s.countryId as CountryId,
    }));

  const seedEntries = generateCountryOwnedSeedData(statesForSeed, preset, true)
    .filter(
      (e) =>
        e.corporation.soe && commandCountries.includes(e.corporation.countryOwnerId as CountryId)
    )
    .map((entry) => {
      if (!isRpMode) return entry;
      const countryId = entry.corporation.countryOwnerId as string;
      const headquartersState = remapStateId(countryId, entry.corporation.headquartersState);
      return {
        ...entry,
        corporation: { ...entry.corporation, headquartersState },
        sectors: entry.sectors.map((sector) => ({
          ...sector,
          stateId: remapStateId(countryId, sector.stateId),
        })),
      };
    });

  let soesCreated = 0;
  let soesReused = 0;
  let sectorsUpserted = 0;

  // States this run actually covers, per (country, sector type). The deletes
  // below must never reach past them: after a merge the survivor owns regions
  // the seed never built SOE rows for, and wiping those regions' sectors while
  // creating nothing in their place destroys live production.
  const coveredStatesByCountryType = new Map<
    string,
    { countryId: CountryId; sectorType: OperatingSectorType; stateIds: Set<string> }
  >();
  const markCovered = (countryId: CountryId, sectorType: OperatingSectorType, stateId: string) => {
    const key = `${countryId}:${sectorType}`;
    let covered = coveredStatesByCountryType.get(key);
    if (!covered) {
      covered = { countryId, sectorType, stateIds: new Set<string>() };
      coveredStatesByCountryType.set(key, covered);
    }
    covered.stateIds.add(stateId);
  };

  for (const entry of seedEntries) {
    const sectorType = (entry.corporation.assignedSectorTypes?.[0] ??
      entry.corporation.type) as OperatingSectorType;
    const countryId = entry.corporation.countryOwnerId as CountryId;

    const existing = await corporationsCollection(db).findOne({
      countryOwnerId: countryId,
      assignedSectorTypes: sectorType,
    });

    let corpId = existing?._id ?? entry.corporation._id;
    if (!existing) {
      if (!dryRun) {
        // Never overwrite an ObjectId that already belongs to another corp
        // (legacy 3-digit SOE ids collided with the first band map).
        const idTaken = await corporationsCollection(db).findOne(
          { _id: corpId },
          { projection: { _id: 1, countryOwnerId: 1 } }
        );
        if (idTaken) {
          corpId = new ObjectId();
        }

        const { _id, sequentialId: seedSequentialId, ...corpData } = entry.corporation;
        let sequentialId = seedSequentialId;
        if (sequentialId != null) {
          const conflict = await corporationsCollection(db).findOne(
            { sequentialId },
            { projection: { _id: 1 } }
          );
          if (conflict && !conflict._id.equals(corpId)) {
            const [maxRow] = await corporationsCollection(db)
              .find({ sequentialId: { $type: NUMERIC_BSON_TYPE } })
              .project({ sequentialId: 1 })
              .sort({ sequentialId: -1 })
              .limit(1)
              .toArray();
            sequentialId = (maxRow?.sequentialId ?? sequentialId) + 1;
          }
        }
        await corporationsCollection(db).updateOne(
          { _id: corpId },
          { $set: { ...corpData, ...(sequentialId != null ? { sequentialId } : {}) } },
          { upsert: true }
        );
      }
      soesCreated++;
    } else {
      if (!dryRun) {
        await corporationsCollection(db).updateOne(
          { _id: corpId },
          {
            $set: {
              soe: entry.corporation.soe,
              assignedSectorTypes: [sectorType],
              name: entry.corporation.name,
              description: entry.corporation.description,
              updatedAt: new Date(),
            },
          }
        );
      }
      soesReused++;
    }

    for (const sector of entry.sectors) {
      markCovered(countryId, sectorType, sector.stateId);
    }

    // Drop sectors for this country/type that still hang off a foreign corp
    // (ObjectId overwrite fallout from the first heal), but ONLY in
    // states this run covers with a fresh SOE row. Anything outside that set
    // (an absorbed region the seed has no row for) keeps its sectors; the
    // nationalization mechanic, with compensation, is what moves those.
    if (!dryRun && entry.sectors.length > 0) {
      await corporateSectorsCollection(db).deleteMany({
        countryId,
        sectorType: sectorType,
        stateId: { $in: [...new Set(entry.sectors.map((s) => s.stateId))] },
        corporationId: { $ne: corpId },
      });
    }

    for (const sector of entry.sectors) {
      if (!dryRun) {
        const { _id: _sectorId, corporationId: _ignored, ...sectorData } = sector;
        await corporateSectorsCollection(db).updateOne(
          {
            corporationId: corpId,
            stateId: sector.stateId,
            sectorType: sector.sectorType,
          },
          {
            $set: {
              ...sectorData,
              corporationId: corpId,
            },
          },
          { upsert: true }
        );
      }
      sectorsUpserted++;
    }
  }

  const result: ReconcileCommandEconomySoesResult = {
    commandCountries,
    soesCreated,
    soesReused,
    sectorsUpserted,
  };
  log(
    `reconcileCommandEconomySoes: ${commandCountries.join(",")}` +
      ` soesCreated=${soesCreated} soesReused=${soesReused}` +
      ` sectorsUpserted=${sectorsUpserted}` +
      (dryRun ? " (dry-run)" : "")
  );
  return result;
}
