import { beforeAll, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { COUNTRY_ORDER, type CountryId } from "@/lib/constants/countries";
import { GLOBAL_STATE_COUNTRY_ID } from "@/lib/country/rules/countryTier";
import { countriesByTier, tierFor, type ShippingPreset } from "@/lib/world/eraRoster";
import { getPresetMonetaryScope } from "@/lib/monetaryPolicy/presetMonetaryScope";

// Every case runs inside its own isolated Vitest module registry so seeders
// importing getDb() still use the same test database as the fixture.
vi.mock("@/lib/mongodb", async () => {
  const fixture = await import("@/lib/test-utils/__fixtures__/bootstrapProbe");
  return {
    getDb: vi.fn(async () => fixture.currentProbeDb()),
    getMongoClient: vi.fn(async () => ({ db: () => ({ command: async () => ({}) }) })),
  };
});

/** Collections a country's presence or absence shows up in. */
const COUNTRY_SCOPED = [
  "politicalParties",
  "states",
  "statePolicies",
  "electedOfficials",
  "npps",
  "statePartyOrg",
] as const;

interface Built {
  db: Db;
  counts: Record<string, Record<string, number>>;
}

export function registerPresetBootstrapChecks(preset: ShippingPreset) {
  let built: Built;

  beforeAll(async () => {
    const { probeBootstrap } = await import("@/lib/test-utils/__fixtures__/bootstrapProbe");
    const { db } = await probeBootstrap(preset);
    const counts: Record<string, Record<string, number>> = {};
    for (const collection of COUNTRY_SCOPED) {
      counts[collection] = {};
      for (const country of COUNTRY_ORDER) {
        counts[collection][country] = await db.collection(collection).countDocuments({
          countryId: country,
        });
      }
    }
    built = { db, counts };
  }, 600_000);

  it("seeds nothing for a country the era does not contain", () => {
    const { counts } = built;
    const leaks: string[] = [];
    for (const country of countriesByTier(preset, "absent")) {
      for (const collection of COUNTRY_SCOPED) {
        const n = counts[collection][country] ?? 0;
        if (n > 0) leaks.push(`${country} has ${n} ${collection}`);
      }
    }
    expect(leaks, leaks.join("; ")).toEqual([]);
  });

  it("seeds parties and regions for every live country", () => {
    const { counts } = built;
    const missing: string[] = [];
    for (const country of COUNTRY_ORDER) {
      const tier = tierFor(preset, country);
      if (tier !== "player" && tier !== "econ") continue;
      if ((counts.states[country] ?? 0) === 0) missing.push(`${country} has no regions`);
      if ((counts.politicalParties[country] ?? 0) === 0) missing.push(`${country} has no parties`);
    }
    expect(missing, missing.join("; ")).toEqual([]);
  });

  it("writes an enablement row matching the roster tier", async () => {
    const { db } = built;
    const wrong: string[] = [];
    for (const country of COUNTRY_ORDER) {
      // The US runs off the global GameState and has no row by design.
      if (country === GLOBAL_STATE_COUNTRY_ID) continue;
      const row = await db
        .collection<{ _id: string; enabledForPlayers?: boolean; absentInEra?: boolean }>(
          "countryGameStates"
        )
        .findOne({ _id: country });
      if (!row) {
        wrong.push(`${country} has no countryGameStates row`);
        continue;
      }
      const tier = tierFor(preset, country as CountryId);
      if (Boolean(row.enabledForPlayers) !== (tier === "player")) {
        wrong.push(`${country} enabledForPlayers=${row.enabledForPlayers} for tier ${tier}`);
      }
      if (Boolean(row.absentInEra) !== (tier === "absent")) {
        wrong.push(`${country} absentInEra=${row.absentInEra} for tier ${tier}`);
      }
    }
    expect(wrong, wrong.join("; ")).toEqual([]);
  });

  it("gives every central bank a national fiscal document", async () => {
    const { db } = built;
    const banks = await db
      .collection<{ countryId: CountryId }>("centralBanks")
      .find({}, { projection: { countryId: 1 } })
      .toArray();
    const budgets = await db
      .collection<{ countryId: CountryId }>("federalBudget")
      .find({}, { projection: { countryId: 1 } })
      .toArray();
    const banked = banks.map(({ countryId }) => countryId);
    const budgeted = new Set(budgets.map(({ countryId }) => countryId));
    const scope = getPresetMonetaryScope(preset);

    expect(banked).toEqual(expect.arrayContaining(scope.centralBankCountries));
    expect(banked.every((countryId) => budgeted.has(countryId))).toBe(true);
    for (const { countryId } of scope.exclusions) expect(banked).not.toContain(countryId);
  });

  it("includes East German parties only before reunification", () => {
    const eastGermanParties = built.counts.politicalParties.DD ?? 0;
    if (preset === "1953-default") expect(eastGermanParties).toBeGreaterThan(0);
    else expect(eastGermanParties).toBe(0);
  });
}
