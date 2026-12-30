import { ObjectId, type Db } from "mongodb";
import type { PoliticalParty } from "@/lib/db/types/party";
import {
  politicalParties as usParties,
  type PartySeed,
} from "@/lib/seeds/reference/politicalParties";
import { ukParties } from "../countries/uk/data/ukParties";
import { deParties } from "../countries/de/data/deParties";
import { jpParties } from "@/lib/countries/jp/data/jpParties";
import { brParties } from "../countries/br/data/brParties";
import { ieParties } from "../countries/ie/data/ieParties";
import { cnParties } from "../countries/cn/data/cnParties";
import { resolveSeedPartyTier } from "./defaultPartyTiers";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { logger } from "@/lib/observability/logger";

/**
 * True when this party seed should be created under the given preset.
 * Seeds without an explicit `validForPresets` list are preset-agnostic
 * (the common case).
 */
export function isPartyValidForPreset(seed: PartySeed, preset: string): boolean {
  return !seed.validForPresets || seed.validForPresets.includes(preset);
}

/**
 * Select a complete party roster for a preset. Countries without a newly
 * authored roster inherit their nearest earlier roster instead of booting with
 * zero parties. Explicit rows for the requested preset always win as a group.
 */
/**
 * Choose the party roster for a preset, falling back to an earlier one when
 * the preset has none of its own.
 *
 * The fallback is ungated on purpose. French and Italian parties are tagged
 * 1953/1979/1991 only, so a 2019 world inherits the 1991 roster and seats
 * Democrazia Cristiana, dissolved in 1994. Wrong history, but the alternative
 * (gating so those countries get nothing) boots France with zero parties, and
 * a country with no parties cannot hold an election. partyRosterCoverage.test.ts
 * forbids that. The real fix is authoring modern French and Italian rosters.
 */
export function selectPartyRosterForPreset(seeds: PartySeed[], preset: string): PartySeed[] {
  const direct = seeds.filter((seed) => isPartyValidForPreset(seed, preset));
  if (direct.length > 0) return direct;

  const requestedYear = Number.parseInt(preset, 10);
  const availableYears = seeds
    .flatMap((seed) => seed.validForPresets ?? [])
    .map((id) => Number.parseInt(id, 10))
    .filter((year) => Number.isFinite(year) && year <= requestedYear)
    .sort((a, b) => b - a);
  const fallbackYear = availableYears[0];
  if (fallbackYear === undefined) return seeds.filter((seed) => !seed.validForPresets);
  return seeds.filter(
    (seed) => !seed.validForPresets || seed.validForPresets.includes(`${fallbackYear}-default`)
  );
}

/** Cleanup preserves the selected roster, including an explicitly allowed fallback. */
export function presetMismatchedPartyNames(
  seeds: PartySeed[],
  preset: string,
  fallbackCountries: ReadonlySet<string>
): Array<{ countryId: PartySeed["countryId"]; name: string }> {
  const byCountry = new Map<string, PartySeed[]>();
  for (const seed of seeds) {
    const rows = byCountry.get(seed.countryId) ?? [];
    rows.push(seed);
    byCountry.set(seed.countryId, rows);
  }
  const activeKeys = new Set(
    [...byCountry].flatMap(([countryId, rows]) =>
      (fallbackCountries.has(countryId)
        ? selectPartyRosterForPreset(rows, preset)
        : rows.filter((seed) => isPartyValidForPreset(seed, preset))
      ).map((seed) => `${seed.countryId}:${seed.name}`)
    )
  );
  return seeds
    .filter(
      (seed) =>
        seed.validForPresets &&
        !seed.validForPresets.includes(preset) &&
        !activeKeys.has(`${seed.countryId}:${seed.name}`)
    )
    .map((seed) => ({ countryId: seed.countryId, name: seed.name }));
}

/**
 * Deletes default parties whose seed declares `validForPresets` that excludes
 * the active preset. Country seeders call this before upserting so a reseed
 * self-heals worlds that still carry wrong-era defaults (e.g. MSZMP lingering
 * beside MDP in a 1953 Hungary world). Seeds without `validForPresets` are
 * never pruned (preset-agnostic).
 *
 * @returns Number of party documents deleted
 */
export async function prunePresetMismatchedDefaultParties(
  db: Db,
  seeds: PartySeed[],
  preset: string
): Promise<number> {
  // A party name can be represented by more than one era seed. Do not delete
  // the persisted party when another seed with the same identity is active.
  const activeKeys = new Set(
    seeds
      .filter((seed) => isPartyValidForPreset(seed, preset))
      .map((seed) => `${seed.countryId}:${seed.name}`)
  );
  const mismatched = seeds
    .filter(
      (seed) =>
        seed.validForPresets &&
        !seed.validForPresets.includes(preset) &&
        !activeKeys.has(`${seed.countryId}:${seed.name}`)
    )
    .map((seed) => ({ countryId: seed.countryId, name: seed.name }));
  if (mismatched.length === 0) return 0;
  const result = await politicalPartiesCollection(db).deleteMany({
    $or: mismatched.map(({ countryId, name }) => ({
      countryId,
      name,
      isDefault: true,
    })),
  });
  return result.deletedCount ?? 0;
}

/**
 * Ensures all default parties exist in the database. Creates missing ones
 * without modifying existing. Looks up by name+country since slug is unused.
 *
 * `preset` filters preset-gated seeds (some parties are 1991-only, others
 * 2019-only). Pass `gameState.preset`; defaults to "2019-default".
 *
 * @returns Number of parties created
 */
export async function ensureDefaultParties(db: Db, preset: string): Promise<number> {
  const now = new Date();
  let partiesCreated = 0;

  // Combine, filter by preset, then sort by country/seedOrder
  const allSeeds: PartySeed[] = [
    ...usParties,
    ...ukParties,
    ...deParties,
    ...jpParties,
    ...brParties,
    ...ieParties,
    ...cnParties,
  ]
    .filter((seed) => isPartyValidForPreset(seed, preset))
    .sort((a, b) => {
      if (a.countryId !== b.countryId) return a.countryId.localeCompare(b.countryId);
      return a.seedOrder - b.seedOrder;
    });

  // Check which parties (default OR custom) already use a seed's name+country.
  // We scan ALL parties — not just default — so a pre-existing player-created
  // party that happens to share a name with a preset-gated default (e.g. a
  // player created "Ulster Unionist Party" under 2019-default before the
  // draftCharter reservation guard was added, then admin switches to
  // 1991-default) doesn't end up with a duplicate-name row inserted
  // alongside it. Defensive partner to the reservation in `draftCharter.ts`.
  const existingParties = await politicalPartiesCollection(db)
    .find({})
    .project({ name: 1, countryId: 1, isDefault: 1 })
    .toArray();

  const existingKey = new Set(existingParties.map((p) => `${p.countryId}:${p.name}`));
  const nonDefaultCollisionKey = new Set(
    existingParties.filter((p) => !p.isDefault).map((p) => `${p.countryId}:${p.name}`)
  );

  for (const seed of allSeeds) {
    const key = `${seed.countryId}:${seed.name}`;
    if (existingKey.has(key)) {
      if (nonDefaultCollisionKey.has(key)) {
        logger.warn(
          "ensureDefaultParties",
          `Skipping default-party seed for "${seed.name}" (${seed.countryId}), name is already held by a non-default party. Resolve manually before the next preset switch.`
        );
      }
      continue;
    }

    const sequentialId = await getNextSequentialId(db, "party", seed.countryId);
    const { seedOrder, validForPresets, ...seedWithoutMeta } = seed;
    void seedOrder;
    void validForPresets;

    const party: PoliticalParty = {
      _id: new ObjectId(),
      sequentialId,
      ...seedWithoutMeta,
      // D5 — seed the Major/Minor tier per the proposal table for this preset
      // (overrides any tier on the seed object). The partyTierTurn phase then
      // keeps it current from live Org.
      tier: resolveSeedPartyTier(seed, preset),
      // All parties default to double-approval on creation. Seed rows that
      // omit the field explicitly write the default so the DB row carries it
      // rather than relying on the route-layer fallback for legacy data.
      transactionApprovalMode: seedWithoutMeta.transactionApprovalMode ?? "double",
      createdAt: now,
      updatedAt: now,
    };

    await politicalPartiesCollection(db).insertOne(party);
    partiesCreated++;
  }

  return partiesCreated;
}
