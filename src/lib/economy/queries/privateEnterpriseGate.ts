/**
 * Creation-side gate: may a PRIVATE corporation come into existence in, or take
 * ownership of production in, this country RIGHT NOW?
 *
 * The authority is the marketization DIAL, never a per-country boolean. A
 * country converting INTO a command economy is blocked on the next read; one
 * converting OUT is released the same way. One place to edit
 * (MARKETIZATION_SCHEDULE) when a regime changes.
 *
 * Two deliberate departures from isCommandEconomy(countryId, year, enabled):
 *
 *  1. It does NOT consult commandEconomyEnabled. That flag gates simulation
 *     subsystems (forex, administered CPI, monobank), whereas "is this a
 *     planned economy" is world data. Honouring it would mean switching the
 *     flag off re-opens private founding inside the USSR.
 *  2. It fails CLOSED. commandEconomyMarketGate answers the MARKET-visibility
 *     question and fails open so a DB hiccup cannot false-block a live game's
 *     expansion. Creation is the opposite trade: a hiccup must not mint a
 *     private corporation inside a planned economy.
 *
 * The threshold is COMMAND_CEILING: fully command blocks, dual-track and above
 * permits, since dual-track runs plan and market engines in parallel and
 * private enterprise is the market half.
 */

import type { Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { MARKETIZATION_SCHEDULE } from "@/lib/constants/marketizationSchedule";
import { scheduledMarketizationLevel } from "@/lib/economy/rules/commandEconomy";
import { isPrivateEnterprisePermittedAtLevel } from "./privateEnterpriseRegime";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import type { GameState } from "@/lib/db/types/gameState";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

export class PrivateEnterpriseBlockedError extends Error {
  readonly countryId: string;
  constructor(countryId: string) {
    super(
      "Private corporations cannot be founded in a command economy. The state controls all enterprise."
    );
    this.name = "PrivateEnterpriseBlockedError";
    this.countryId = countryId;
  }
}

// The pure predicates live in `privateEnterpriseRegime` so a client component can
// import them without dragging the Mongo driver in through this module's
// `getNationalBudgetId` dependency. Re-exported for server callers' convenience.
export {
  isPrivateEnterprisePermittedAtLevel,
  privateEnterpriseBlockedByYear,
} from "./privateEnterpriseRegime";

/**
 * The live marketization level of every country that carries a
 * MARKETIZATION_SCHEDULE entry: the persisted
 * `economicFactors.marketizationLevel` where present, else the era schedule.
 * Countries without a schedule are absent (they are market economies).
 *
 * One `gameState` read plus one `federalBudget` `$in`, regardless of how many
 * countries are registered. Resolve once per sweep and reuse.
 */
export async function loadLiveMarketizationLevels(db: Db): Promise<Map<CountryId, number>> {
  // ONLY a country modelled as planned (i.e. carrying a marketization
  // trajectory) is considered, and only such a country's PERSISTED level is
  // trusted.
  //
  // Without this guard a stray persisted value on a market economy blocks it
  // outright: live prod carries `DE.economicFactors.marketizationLevel =
  // 0.0919`, which is noise from an unrelated write, and reading it would have
  // closed West Germany to private enterprise entirely. The previous gate was
  // accidentally immune because it only ever considered scheduled countries as
  // dynamic candidates; this makes that protection explicit rather than
  // incidental.
  const ids = (Object.keys(COUNTRY_CONFIGS) as CountryId[]).filter(
    (id) => !!MARKETIZATION_SCHEDULE[id]
  );

  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentYear: 1 } }
  );
  const currentYear = gameState?.currentYear ?? null;

  const budgets = await federalBudgetCollection(db)
    .find(
      { _id: { $in: ids.map((id) => getNationalBudgetId(id)) } },
      { projection: { "economicFactors.marketizationLevel": 1 } }
    )
    .toArray();
  const persistedByBudgetId = new Map(
    budgets.map((b) => [b._id, b.economicFactors?.marketizationLevel])
  );

  const levels = new Map<CountryId, number>();
  for (const id of ids) {
    const persisted = persistedByBudgetId.get(getNationalBudgetId(id));
    levels.set(
      id,
      typeof persisted === "number" && Number.isFinite(persisted)
        ? persisted
        : scheduledMarketizationLevel(id, currentYear)
    );
  }
  return levels;
}

/**
 * The live blocked set for every registered country, derived from
 * {@link loadLiveMarketizationLevels}. Market economies are never blocked.
 */
export async function loadPrivateEnterpriseBlockedCountries(db: Db): Promise<Set<CountryId>> {
  const blocked = new Set<CountryId>();
  for (const [id, level] of await loadLiveMarketizationLevels(db)) {
    if (!isPrivateEnterprisePermittedAtLevel(level)) blocked.add(id);
  }
  return blocked;
}

/**
 * Split market rows into those in countries that permit private
 * enterprise and those that do not. Returns blocked set too so callers
 * can re-check rows without a second lookup.
 *
 * Callers must filter from this single source: the NPP sweep derives
 * several indexes from one list, and filtering one while leaving another
 * keeps blocked markets reachable.
 *
 * Reads the marketization dial, so conversions in either direction take
 * effect next turn with no call-site changes.
 */
export async function partitionOpenMarkets<T extends { countryId: string }>(
  db: Db,
  rows: readonly T[]
): Promise<{ open: T[]; blocked: Set<CountryId> }> {
  const blocked = await loadPrivateEnterpriseBlockedCountries(db);
  return { open: rows.filter((r) => !blocked.has(r.countryId as CountryId)), blocked };
}

/**
 * Boolean form, for call sites that return a validation result rather than
 * throwing. Fails closed: any lookup failure reports blocked.
 */
export async function isPrivateEnterpriseBlocked(db: Db, countryId: string): Promise<boolean> {
  try {
    return (await loadPrivateEnterpriseBlockedCountries(db)).has(countryId as CountryId);
  } catch {
    return true;
  }
}

/**
 * Throws `PrivateEnterpriseBlockedError` when this country is fully command.
 * Fails closed: any lookup failure blocks rather than permits.
 */
export async function assertPrivateEnterprisePermitted(db: Db, countryId: string): Promise<void> {
  if (await isPrivateEnterpriseBlocked(db, countryId)) {
    throw new PrivateEnterpriseBlockedError(countryId);
  }
}
