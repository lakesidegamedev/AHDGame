/**
 * Seeding Reg/Org from curated lane templates. Runs after statePartyOrg seeding.
 * For each StateRegistrationSeed: maps party abbr to politicalParties.sequentialId,
 * updates statePartyOrg with organization and registration, upserts
 * stateRegistrationPool with independent and unregistered.
 *
 * Preset-aware: each preset maps to its own curated registrationLanes file.
 * Unknown presets skip Reg seeding entirely.
 */

import type { Db } from "mongodb";
import {
  buildAllRegistrationSeeds,
  validateSeed,
  type StateRegistrationSeed,
} from "@/lib/seeds/registration/registrationLanes";
import { build1953RegistrationSeeds } from "@/lib/seeds/registration/registrationLanes1953";
import { build1979RegistrationSeeds } from "@/lib/countries/us/data/usRegistrationLanes1979";
import { build1991RegistrationSeeds } from "@/lib/seeds/registration/registrationLanes1991";
import { build1999RegistrationSeeds } from "@/lib/countries/us/data/usRegistrationLanes1999";
import { build2007RegistrationSeeds } from "@/lib/countries/us/data/usRegistrationLanes2007";
import { build2023RegistrationSeeds } from "@/lib/countries/us/data/usRegistrationLanes2023";
import { build2027RegistrationSeeds } from "@/lib/seeds/registration/registrationLanes2027";
import { build2019RegistrationSeeds } from "@/lib/seeds/registration/registrationLanes2019";
import type { CountryId } from "@/lib/constants/countries";
import {
  isRpDemotedCountry,
  isRpMode,
  rpRegionIdForSource,
  type RegionMode,
} from "@/lib/world/rp/rpModeManifest";
import { NUMERIC_BSON_TYPE } from "@/lib/db/queryHelpers";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { stateRegistrationPoolCollection } from "@/lib/db/repositories/stateRegistrationPool";

interface SeedResult {
  presetUsed: string;
  rowsProcessed: number;
  partyOrgRowsUpdated: number;
  poolRowsUpserted: number;
  poolRowsDeleted: number;
  warnings: string[];
}

/** Everything a new party row needs besides its strength. */
const emptyPartyOrgRow = {
  chairId: null,
  viceChairId: null,
  treasurerId: null,
  treasury: 0,
  stateTaxRate: 0,
  politicalStrength: 0,
  hasPresence: true,
  consecutiveLosses: 0,
} as const;

/**
 * Resolve which Reg/Org seed bundle to apply for a given preset.
 *
 * Returns null when the preset has no curated Reg data — caller should
 * skip seeding rather than fall back to a different era's numbers, since
 * cross-era seeding produces anachronistic results
 * (e.g. 2019 Reg shares in a 1991 game).
 */
function selectSeedBundle(presetId: string): StateRegistrationSeed[] | null {
  if (presetId === "2019-default") {
    return build2019RegistrationSeeds();
  }
  if (presetId === "empty" || presetId === "2019-no-parties") {
    return buildAllRegistrationSeeds();
  }
  if (presetId === "1953-default") {
    return build1953RegistrationSeeds();
  }
  if (presetId === "1979-default") {
    return build1979RegistrationSeeds();
  }
  if (presetId === "1991-default") {
    return build1991RegistrationSeeds();
  }
  if (presetId === "1999-default") {
    return build1999RegistrationSeeds();
  }
  if (presetId === "2007-default") {
    return build2007RegistrationSeeds();
  }
  if (presetId === "2023-default") {
    return build2023RegistrationSeeds();
  }
  if (presetId === "2027-default") {
    return build2027RegistrationSeeds();
  }
  return null;
}

export async function seedRegistrationLanes(
  db: Db,
  presetId: string,
  log: (msg: string) => void = () => {},
  regionMode: RegionMode = "full"
): Promise<SeedResult> {
  const result: SeedResult = {
    presetUsed: presetId,
    rowsProcessed: 0,
    partyOrgRowsUpdated: 0,
    poolRowsUpserted: 0,
    poolRowsDeleted: 0,
    warnings: [],
  };

  const bundle = selectSeedBundle(presetId);
  if (!bundle) {
    log(`seedRegistrationLanes: no curated Reg data for preset "${presetId}" — skipping`);
    return result;
  }

  // Build a per-country `abbr → sequentialId` lookup once. Parties seeded
  // via `runSeed` / country seeders have a stable `abbreviation` field.
  const allParties = await politicalPartiesCollection(db).find({}).toArray();
  const abbrLookup: Record<CountryId, Map<string, string>> = {
    US: new Map(),
    UK: new Map(),
    DE: new Map(),
    JP: new Map(),
    IE: new Map(),
    BR: new Map(),
    CN: new Map(),
    NG: new Map(),
    HU: new Map(),
    PL: new Map(),
    RO: new Map(),
    YU: new Map(),
    BG: new Map(),
    UKR: new Map(),
    BLR: new Map(),
    CS: new Map(),
    BAL: new Map(),
    RU: new Map(),
    FR: new Map(),
    IT: new Map(),
    ES: new Map(),
    SE: new Map(),
    TR: new Map(),
    GR: new Map(),
    AT: new Map(),
    FI: new Map(),
    DD: new Map(),
    SCO: new Map(),
    WAL: new Map(),
    CA: new Map(),
    QC: new Map(),
    AB: new Map(),
    RTX: new Map(),
    NEN: new Map(),
    RCA: new Map(),
    IN: new Map(),
    AU: new Map(),
    KR: new Map(),
    TW: new Map(),
    SA: new Map(),
    IR: new Map(),
    MX: new Map(),
    ZA: new Map(),
    AR: new Map(),
  };
  for (const p of allParties) {
    const map = abbrLookup[p.countryId];
    if (map && p.abbreviation) {
      map.set(p.abbreviation.toUpperCase(), String(p.sequentialId));
    }
  }

  const rpActive = isRpMode(regionMode);
  // These worlds seed rows here first; the chamber rosters that follow keep them.
  const createsRows = presetId === "2019-default" || presetId === "2027-default";
  const now = new Date();
  const seenRpPools = new Set<string>();
  const rpPartyAgg = new Map<
    string,
    {
      countryId: CountryId;
      targetStateId: string;
      abbreviation: string;
      partyId: string;
      org: number;
      reg: number;
      weight: number;
      totalWeight: number;
    }
  >();
  const rpPoolAgg = new Map<
    string,
    {
      countryId: CountryId;
      targetStateId: string;
      independent: number;
      unregistered: number;
      totalWeight: number;
    }
  >();
  const rpSourcePopulations = new Map<string, number>();
  if (rpActive && bundle.some((row) => !isRpDemotedCountry(row.countryId))) {
    const { REGION_TABLES } = await import("@/lib/seeds/contract/regionTables");
    const presetKey = presetId as keyof (typeof REGION_TABLES)[string]["table"];
    for (const row of bundle) {
      const regions = REGION_TABLES[row.countryId]?.table[presetKey] ?? [];
      const source = regions.find((region) => String(region._id) === row.stateId);
      if (source && typeof source.population === "number" && source.population > 0) {
        rpSourcePopulations.set(`${row.countryId}:${row.stateId}`, source.population);
      }
    }
  }

  for (const row of bundle) {
    if (rpActive && isRpDemotedCountry(row.countryId)) {
      continue;
    }
    const targetStateId = rpActive
      ? (rpRegionIdForSource(row.countryId, row.stateId) ?? row.stateId)
      : row.stateId;
    const validationError = validateSeed(row);
    if (validationError) {
      result.warnings.push(validationError);
    }

    result.rowsProcessed += 1;

    const countryLookup = abbrLookup[row.countryId];
    if (!countryLookup || countryLookup.size === 0) {
      result.warnings.push(
        `${row.countryId}/${targetStateId}: no political parties seeded for country — skipping row`
      );
      continue;
    }

    if (rpActive) {
      const weight = rpSourcePopulations.get(`${row.countryId}:${row.stateId}`) ?? 1;
      const poolKey = `${row.countryId}:${targetStateId}`;
      const pool = rpPoolAgg.get(poolKey) ?? {
        countryId: row.countryId,
        targetStateId,
        independent: 0,
        unregistered: 0,
        totalWeight: 0,
      };
      pool.independent += row.independent * weight;
      pool.unregistered += row.unregistered * weight;
      pool.totalWeight += weight;
      rpPoolAgg.set(poolKey, pool);
      seenRpPools.add(`${row.countryId}_${targetStateId}`);
      for (const share of row.parties) {
        const partyId = countryLookup.get(share.abbr.toUpperCase());
        if (!partyId) {
          result.warnings.push(
            `${row.countryId}/${row.stateId}: party abbr "${share.abbr}" not found in DB — skipping party`
          );
          continue;
        }
        const key = `${row.countryId}:${targetStateId}:${partyId}`;
        const agg = rpPartyAgg.get(key) ?? {
          countryId: row.countryId,
          targetStateId,
          abbreviation: share.abbr,
          partyId,
          org: 0,
          reg: 0,
          weight: 0,
          totalWeight: 0,
        };
        agg.org += share.org * weight;
        agg.reg += share.reg * weight;
        agg.weight += weight;
        agg.totalWeight += weight;
        rpPartyAgg.set(key, agg);
      }
      continue;
    }

    // Update each party's statePartyOrg row with its org+reg from the seed.
    const preserveOrg =
      presetId === "2019-default" && ["IE", "BR", "NG", "CN"].includes(row.countryId);
    for (const share of row.parties) {
      const sequentialId = countryLookup.get(share.abbr.toUpperCase());
      if (!sequentialId) {
        result.warnings.push(
          `${row.countryId}/${row.stateId}: party abbr "${share.abbr}" not found — skipping party`
        );
        continue;
      }
      const docId = `${row.stateId}_${sequentialId}`;
      const setFields: Record<string, unknown> = {
        registration: share.reg,
        updatedAt: now,
      };
      if (!preserveOrg) setFields.organization = share.org;
      const update = createsRows
        ? {
            $set: {
              countryId: row.countryId,
              stateId: row.stateId,
              partyId: sequentialId,
              ...setFields,
            },
            $setOnInsert: {
              ...emptyPartyOrgRow,
              createdAt: now,
              ...(preserveOrg ? { organization: share.org } : {}),
            },
          }
        : { $set: setFields };
      const writeResult = await statePartyOrgCollection(db).updateOne(
        { _id: docId },
        update,
        createsRows ? { upsert: true } : undefined
      );
      if (writeResult.matchedCount === 0 && (writeResult.upsertedCount ?? 0) === 0) {
        result.warnings.push(
          `${row.countryId}/${row.stateId}: no statePartyOrg row for ${share.abbr} (${docId})`
        );
      } else {
        result.partyOrgRowsUpdated += 1;
      }
    }

    // Upsert the non-party pool row for this state. The composite `_id`
    // matches the design's documented pattern (`${countryId}_${stateId}`).
    const poolId = `${row.countryId}_${row.stateId}`;
    await stateRegistrationPoolCollection(db).updateOne(
      { _id: poolId },
      {
        $set: {
          countryId: row.countryId,
          stateId: row.stateId,
          independent: row.independent,
          unregistered: row.unregistered,
          lastUpdatedTurn: 0,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    );
    result.poolRowsUpserted += 1;
  }

  if (rpActive) {
    for (const agg of rpPartyAgg.values()) {
      const org = Math.round((agg.org / agg.totalWeight) * 1000) / 1000;
      const reg = Math.round((agg.reg / agg.totalWeight) * 1000) / 1000;
      const writeResult = await statePartyOrgCollection(db).updateOne(
        {
          countryId: agg.countryId,
          stateId: agg.targetStateId,
          partyId: agg.partyId,
        },
        {
          $set: { organization: org, registration: reg, updatedAt: now },
          ...(createsRows
            ? {
                $setOnInsert: {
                  _id: `${agg.targetStateId}_${agg.partyId}`,
                  ...emptyPartyOrgRow,
                  createdAt: now,
                },
              }
            : {}),
        },
        { upsert: createsRows }
      );
      if (writeResult.matchedCount === 0 && (writeResult.upsertedCount ?? 0) === 0) {
        result.warnings.push(
          `${agg.countryId}/${agg.targetStateId}: no statePartyOrg row for ${agg.abbreviation} (party ${agg.partyId})`
        );
      } else {
        result.partyOrgRowsUpdated += 1;
      }
    }
    for (const agg of rpPoolAgg.values()) {
      const poolId = `${agg.countryId}_${agg.targetStateId}`;
      await stateRegistrationPoolCollection(db).updateOne(
        { _id: poolId },
        {
          $set: {
            countryId: agg.countryId,
            stateId: agg.targetStateId,
            independent: Math.round((agg.independent / agg.totalWeight) * 1000) / 1000,
            unregistered: Math.round((agg.unregistered / agg.totalWeight) * 1000) / 1000,
            lastUpdatedTurn: 0,
            updatedAt: now,
          },
          $setOnInsert: { createdAt: now },
        },
        { upsert: true }
      );
      result.poolRowsUpserted += 1;
    }
  }

  // A bootstrap reset preserves this collection because the legacy core seed
  // cannot rebuild it. Reconcile the covered preset scope after upserting so
  // stale rows from an earlier bundle cannot survive (notably DC and the
  // pre-statehood AK/HI territories in a 1953 world).
  const coveredCountries = [...new Set(bundle.map((row) => row.countryId))];
  const admittedUSStates = await statesCollection<{
    _id: string;
    countryId?: string;
    admittedYear?: number;
  }>(db)
    .find(
      { countryId: "US", admittedYear: { $type: NUMERIC_BSON_TYPE } },
      { projection: { _id: 1 } }
    )
    .toArray();
  const validPoolIds = rpActive
    ? [
        ...seenRpPools,
        ...bundle
          .filter((row) => !isRpDemotedCountry(row.countryId))
          .map(
            (row) =>
              `${row.countryId}_${rpRegionIdForSource(row.countryId, row.stateId) ?? row.stateId}`
          ),
        ...admittedUSStates.map((state) => `US_${state._id}`),
      ]
    : [
        ...bundle.map((row) => `${row.countryId}_${row.stateId}`),
        ...admittedUSStates.map((state) => `US_${state._id}`),
      ];
  const cleanup = await stateRegistrationPoolCollection(db).deleteMany({
    countryId: { $in: coveredCountries },
    _id: { $nin: validPoolIds },
  });
  result.poolRowsDeleted = cleanup.deletedCount;

  log(
    `seedRegistrationLanes (${presetId}): ${result.rowsProcessed} rows, ${result.partyOrgRowsUpdated} partyOrg updates, ${result.poolRowsUpserted} pool upserts, ${result.poolRowsDeleted} stale pool deletes, ${result.warnings.length} warning(s)`
  );
  for (const w of result.warnings.slice(0, 10)) {
    log(`  ⚠ ${w}`);
  }
  if (result.warnings.length > 10) {
    log(`  …and ${result.warnings.length - 10} more`);
  }

  return result;
}
