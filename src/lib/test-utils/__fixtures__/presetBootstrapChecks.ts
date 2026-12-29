import { isUnionRepublicIn } from "@/lib/countries/ru/data/coldWarRepublicAggregation";
import { beforeAll, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { COUNTRY_ORDER, type CountryId } from "@/lib/constants/countries";
import { GLOBAL_STATE_COUNTRY_ID } from "@/lib/country/rules/countryTier";
import { countriesByTier, tierFor, type ShippingPreset } from "@/lib/world/eraRoster";
import { CORE_COUNTRIES, countryStartStatus, ERA_START_REPORT } from "@/lib/world/eraReadiness";
import { missingStartParts, readCountryStartRow } from "./countryStartRows";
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
  const recorded = ERA_START_REPORT[preset];
  if (!recorded.starts) {
    it("still fails to start for the recorded reason", async () => {
      const { probeBootstrap } = await import("@/lib/test-utils/__fixtures__/bootstrapProbe");
      // When this era starts, record its countries in eraStartReport.json.
      await expect(probeBootstrap(preset)).rejects.toThrow(recorded.error);
    }, 600_000);
    return;
  }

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
      // An era that opens the US runs it off the global GameState, with no row.
      if (country === GLOBAL_STATE_COUNTRY_ID && tierFor(preset, country) === "player") continue;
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
      // A republic the world seeds inside the USSR has no country of its own.
      const absent = tier === "absent" || isUnionRepublicIn(preset, country);
      if (Boolean(row.absentInEra) !== absent) {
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

  it("holds exactly the core countries the readiness report claims", async () => {
    const lines: string[] = [];
    const wrong: string[] = [];
    for (const country of CORE_COUNTRIES) {
      const row = await readCountryStartRow(built.db, country, preset);
      const missing = missingStartParts(row);
      const counts = Object.entries(row).map(([part, value]) => `${part}=${value}`);
      lines.push(`${country}: ${countryStartStatus(missing)} | ${counts.join(" ")}`);
      const claimed = recorded.countries[country]?.missing ?? [];
      if (missing.join() !== claimed.join()) {
        wrong.push(
          `${country} is missing [${missing.join(", ")}] but the report says [${claimed.join(", ")}]`
        );
      }
    }
    console.info(`${preset} core countries\n${lines.join("\n")}`);
    expect(wrong, `${wrong.join("; ")}. Update src/lib/world/eraStartReport.json.`).toEqual([]);
  });

  it("includes East German parties only before reunification", () => {
    const eastGermanParties = built.counts.politicalParties.DD ?? 0;
    if (tierFor(preset, "DD") !== "absent") expect(eastGermanParties).toBeGreaterThan(0);
    else expect(eastGermanParties).toBe(0);
  });

  if (preset === "2019-default") {
    it("seeds complete 2019 substrate for every enabled country", async () => {
      const { db } = built;
      const countries = [
        "US",
        "UK",
        "JP",
        "DE",
        "IE",
        "BR",
        "CN",
        "NG",
        "HU",
        "PL",
        "RO",
        "BG",
        "RU",
        "FR",
        "IT",
        "ES",
        "SE",
        "TR",
        "GR",
        "AT",
        "FI",
      ] as const;
      const failures: string[] = [];
      for (const countryId of countries) {
        const regions = await db.collection("states").find({ countryId }).toArray();
        const stateIds = regions.map((r) => String(r._id));
        if (regions.length === 0) {
          failures.push(`${countryId}: no states`);
          continue;
        }
        const checks: Array<[string, number, number]> = [
          [
            "politicalParties",
            await db.collection("politicalParties").countDocuments({ countryId }),
            1,
          ],
          ["statePartyOrg", await db.collection("statePartyOrg").countDocuments({ countryId }), 1],
          [
            "stateDemographics",
            await db.collection("stateDemographics").countDocuments({ countryId }),
            regions.length,
          ],
          [
            "stateRegistrationPool",
            await db.collection("stateRegistrationPool").countDocuments({ countryId }),
            regions.length,
          ],
          [
            "politicalMetrics",
            await db.collection("politicalMetrics").countDocuments({ countryId }),
            regions.length,
          ],
          [
            "regionDemographics",
            await db
              .collection<{ _id: string }>("regionDemographics")
              .countDocuments({ _id: { $in: stateIds } }),
            regions.length,
          ],
          [
            "macroMetrics",
            await db
              .collection<{ _id: string }>("macroMetrics")
              .countDocuments({ _id: { $in: stateIds } }),
            regions.length,
          ],
          [
            "stateBaselines",
            await db
              .collection<{ _id: string }>("stateBaselines")
              .countDocuments({ _id: { $in: stateIds } }),
            regions.length,
          ],
          ["federalBudget", await db.collection("federalBudget").countDocuments({ countryId }), 1],
        ];
        for (const [name, actual, minimum] of checks) {
          if (actual < minimum) failures.push(`${countryId}: ${name}=${actual} < ${minimum}`);
        }
      }
      expect(failures, failures.join("; ")).toEqual([]);
    });
  }
}
