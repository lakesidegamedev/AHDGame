import { isUnionRepublicIn } from "@/lib/countries/ru/data/coldWarRepublicAggregation";
import type { Db } from "mongodb";
import { COUNTRY_CONFIGS, COUNTRY_ORDER, type CountryId } from "@/lib/constants/countries";
import type { CountryStatus } from "@/lib/constants/countries";
import {
  isShippingPreset,
  tierFor,
  type CountryEraTier,
  type ShippingPreset,
} from "@/lib/world/eraRoster";
import {
  isRpActiveCountry,
  isRpBackgroundCountry,
  isRpMode,
  type RegionMode,
} from "@/lib/world/rp/rpModeManifest";
import { startingTier } from "@/lib/world/openCountries";
import { isKnownPreset } from "@/lib/seeds/presetSelector";
import { assertCanOpenCountryToPlayers } from "@/lib/world/countryReadinessContract";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";

/**
 * Per-preset country enablement. `countryGameStates` rows are normally written
 * only by the admin panel; without this, a reset leaves enablement at each
 * country's CONFIG status, so era-specific countries never turn on. This writes
 * the access tier for the chosen preset so the era is playable after reset.
 *
 * Rows are written for EVERY registered country in every shipping preset.
 * Leaving admin-managed rows to win across a reset is how 2019 drifted into six
 * player countries instead of three.
 *
 * The US runs off the global GameState, so it carries no row in an era that opens
 * it to players. An era that closes it needs the row, because the access
 * resolvers read a missing US row as "open".
 *
 * Player tiers are gated by the archetype-aware readiness contract: a legacy
 * `player` access with hard blockers fails loudly rather than shipping an
 * incomplete launch.
 */
export type Tier = {
  enabledForPlayers: boolean;
  economyPreview: boolean;
  status: CountryStatus;
};

const PLAYER: Tier = { enabledForPlayers: true, economyPreview: false, status: "active" };
const ECON: Tier = { enabledForPlayers: false, economyPreview: true, status: "beta" };
// NPP-only countries still participate in the turn engine. `coming-soon` is a
// presentation state that getSimulatedCountryIds deliberately excludes, so it
// cannot represent an autonomous NPC country. `beta` keeps the country in the
// simulation while economyPreview=false keeps it out of expanded-economy UI.
const NPP: Tier = { enabledForPlayers: false, economyPreview: false, status: "beta" };
const GLOBAL_GAME_STATE_COUNTRY_ID = COUNTRY_CONFIGS.US.id;

/** True when the era opens the US to players, which is what a missing US row means. */
function runsWithoutRow(preset: ShippingPreset, countryId: CountryId): boolean {
  return countryId === GLOBAL_GAME_STATE_COUNTRY_ID && tierFor(preset, countryId) === "player";
}

/** The row the roster says a country should carry in a given preset. */
type RosterRow = Tier & { absentInEra: boolean; backgroundCountry: boolean };

const TIER_ROWS: Record<CountryEraTier, RosterRow | null> = {
  player: { ...PLAYER, absentInEra: false, backgroundCountry: false },
  econ: { ...ECON, absentInEra: false, backgroundCountry: false },
  npp: { ...NPP, absentInEra: false, backgroundCountry: false },
  // Registered and not joinable, like an NPP country, but the flag takes it
  // out of every per-country turn phase.
  background: { ...NPP, absentInEra: false, backgroundCountry: true },
  // A country absent from this era gets the NPP row plus the flag. It is a
  // separate concept from dissolution — see `absentInEra` in gameState.ts.
  absent: { ...NPP, absentInEra: true, backgroundCountry: false },
  // Latent countries are unregistered by definition, so they are never in
  // COUNTRY_ORDER and this loop never reaches them. Null rather than a row, so
  // a roster/registry contradiction fails loudly instead of writing a state
  // that would surface a country the codebase deliberately hides.
  latent: null,
};

/**
 * Reject a preset that is neither a shipping era nor one of the deliberate
 * special presets (`empty`, `2019-no-parties`).
 *
 * Returning null for anything unrecognised would turn a typo into a silent
 * no-op reset, so this must fail loudly.
 */
function assertRecognisedPreset(preset: string): void {
  if (isShippingPreset(preset) || isKnownPreset(preset)) return;
  throw new Error(
    `No world entity roster for preset "${preset}"; refusing to guess an enablement map.`
  );
}

/**
 * Countries this preset contains: every registered country the roster does not
 * mark `absent`, minus the US, which runs off the global `GameState`. Null for
 * the special presets that deliberately seed no era.
 *
 * Not the same set as the rows `seedCountryGameStates` writes — that writes one
 * for every registered country, absent ones included, carrying
 * `absentInEra: true`. Callers of this function ask what a reset *produces*
 * (`seededCountryIdsForPreset` turns it into the seed diagnostic's expected
 * country set), so an absent country here makes the diagnostic demand budgets
 * and regions for a country the seeders correctly skip.
 */
export function getPresetEnablementCountries(preset: string): CountryId[] | null {
  assertRecognisedPreset(preset);
  if (!isShippingPreset(preset)) return null;
  return COUNTRY_ORDER.filter(
    (id) => id !== GLOBAL_GAME_STATE_COUNTRY_ID && tierFor(preset, id) !== "absent"
  );
}

/**
 * Per-country access tier for a preset, or null when this era does not contain
 * the country.
 *
 * `absent` returns null rather than the NPP row `seedCountryGameStates` writes.
 * The two paths answer different questions: the seeder needs a row for every
 * registered country so a world moving 2019 -> 1953 brings East Germany back,
 * while this accessor answers "is this country enabled here", and a country the
 * era does not contain is not enabled at any tier. The pre-roster
 * implementation drew the same line by reading manifest entries, which an
 * absent country does not have.
 */
export function getPresetEnablementTier(preset: string, countryId: CountryId): Tier | null {
  assertRecognisedPreset(preset);
  if (!isShippingPreset(preset)) return null;
  if (runsWithoutRow(preset, countryId)) return null;
  const tierId = tierFor(preset, countryId);
  if (tierId === "absent") return null;
  const row = TIER_ROWS[tierId];
  if (!row) return null;
  const { absentInEra: _absentInEra, backgroundCountry: _backgroundCountry, ...tier } = row;
  void _absentInEra;
  void _backgroundCountry;
  return tier;
}

export async function seedCountryGameStates(
  db: Db,
  preset: string,
  startingYear: number,
  log: (msg: string) => void = () => {},
  options?: {
    resetColdWarRepublicRegions?: boolean;
    regionMode?: RegionMode;
    /** This world's own list of joinable countries. Absent uses the era's default. */
    openCountries?: readonly CountryId[];
  }
) {
  assertRecognisedPreset(preset);
  if (!isShippingPreset(preset)) {
    log(`[countryGameStates] ${preset} seeds no era — no enablement rows written`);
    return;
  }
  const regionMode: RegionMode = options?.regionMode ?? "full";
  const rpActive = isRpMode(regionMode) && preset === "2027-default";
  const now = new Date();
  let n = 0;
  for (const cid of COUNTRY_ORDER) {
    const eraTier = tierFor(preset, cid);
    const rpTier = isRpActiveCountry(cid)
      ? "player"
      : isRpBackgroundCountry(preset, cid, regionMode)
        ? "background"
        : eraTier;
    const tierId = startingTier(rpActive ? rpTier : eraTier, cid, options?.openCountries);
    if (cid === GLOBAL_GAME_STATE_COUNTRY_ID && tierId === "player") {
      // A world moving 1953 -> 2027 must not keep the access fields that closed
      // the US. Anything else stored on its row is left alone.
      await countryGameStatesCollection(db).updateOne(
        { _id: cid },
        { $unset: { enabledForPlayers: "", economyPreview: "", status: "" } }
      );
      continue;
    }
    const tier = TIER_ROWS[tierId];
    if (!tier) {
      throw new Error(
        `${cid} is latent in ${preset} but present in COUNTRY_ORDER — the roster and the ` +
          `registered set disagree. Fix the roster or COUNTRY_ORDER; do not write a row.`
      );
    }
    // 2027 Realpolitik Mode intentionally opens all 20 RP_ACTIVE_COUNTRIES per
    // rpModeManifest.ts; full-mode worlds keep enforcing the readiness gate.
    if (tier.enabledForPlayers && !rpActive) {
      assertCanOpenCountryToPlayers(cid, preset);
    }
    const unsetFields: Record<string, ""> = {
      externalForeignPolicyController: "",
      ...(countryHasFeature("bgAdmin", cid) ? { bgOrdinaryAssemblySinceTurn: "" } : {}),
      ...(countryHasFeature("yuAdmin", cid)
        ? {
            yuSuccessionMandateSinceTurn: "",
            yuSettlementAppliedSinceTurn: "",
            dissolvedTurn: "",
          }
        : {}),
      ...(countryHasFeature("ruAdmin", cid)
        ? {
            ruSovietSuccessionSinceTurn: "",
            ruProvisionalCongressSeats: "",
            ruPresidencyMandateSinceTurn: "",
            ruPresidencyElectionCertifiedSinceTurn: "",
            ruFederalAssemblyMandateSinceTurn: "",
            ruFederalAssemblyElectionCertifiedSinceTurn: "",
            ruPresidencySinceTurn: "",
            ruCongressDissolvedSinceTurn: "",
            ruFederalAssemblySinceTurn: "",
          }
        : {}),
    };
    await countryGameStatesCollection(db).updateOne(
      { _id: cid },
      {
        $set: {
          enabledForPlayers: tier.enabledForPlayers,
          economyPreview: tier.economyPreview,
          status: tier.status,
          // Written true OR false on every reset, never only-when-true, so a
          // world moving 1991 -> 1953 brings East Germany back rather than
          // stranding a flag the previous era set.
          // A republic seeded inside the Union has no country of its own to run.
          absentInEra:
            tier.absentInEra ||
            (options?.resetColdWarRepublicRegions === true && isUnionRepublicIn(preset, cid)),
          // Same true-or-false rule, so a world moving 2027 -> 2019 puts a
          // background country back into the full simulation.
          backgroundCountry: tier.backgroundCountry,
          ...(countryHasFeature("ruAdmin", cid) && options?.resetColdWarRepublicRegions != null
            ? {
                ruColdWarRepublicRegions:
                  options.resetColdWarRepublicRegions &&
                  (preset === "1953-default" || preset === "1979-default"),
              }
            : {}),
          updatedAt: now,
        },
        $setOnInsert: {
          billPoliticalEffectTurns: {},
          currentTurn: 1,
          currentYear: startingYear,
          cycleStartTurn: 1,
          snapElectionPending: false,
          isActive: false,
          lastTurnProcessed: now,
          nextScheduledTurn: null,
          createdAt: now,
        },
        $unset: unsetFields,
      },
      { upsert: true }
    );
    n++;
  }
  log(`[countryGameStates] seeded ${n} country enablement rows for preset ${preset}`);
}
