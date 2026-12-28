vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));

import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { euroMembersAtYear } from "@/lib/currency/rules/eraCurrency";
import { tierFor } from "@/lib/world/eraRoster";
import { getWorldEntityPresetManifest } from "@/lib/world/worldEntityManifest";
import { NATIONAL_FIGURES_2027 } from "@/lib/seeds/reference/nationalFigures2027";

vi.mock("@/lib/mongodb", async () => {
  const fixture = await import("@/lib/test-utils/__fixtures__/bootstrapProbe");
  return {
    getDb: vi.fn(async () => fixture.currentProbeDb()),
    getMongoClient: vi.fn(async () => ({ db: () => ({ command: async () => ({}) }) })),
  };
});

let db: Db;

beforeAll(async () => {
  const { probeBootstrap } = await import("@/lib/test-utils/__fixtures__/bootstrapProbe");
  db = (await probeBootstrap("2027-default")).db;
}, 600_000);

describe("2027 worldsim readiness", () => {
  it("seeds Turkey with a modern population total", async () => {
    const regions = await db
      .collection<{ population: number }>("states")
      .find({ countryId: "TR" })
      .toArray();
    expect(regions.reduce((sum, region) => sum + region.population, 0)).toBe(
      NATIONAL_FIGURES_2027.TR.population
    );
    const { runConformanceChecks } = await import("@/lib/admin/seedDiagnostic/conformance");
    const result = await runConformanceChecks(db, { preset: "2027-default" });
    expect(result.checks.find((check) => check.id === "regions.TR.populationSum")?.severity).toBe(
      "ok"
    );
  });

  it("includes the five successor countries in the effective world", async () => {
    const manifest = getWorldEntityPresetManifest("2027-default");
    for (const countryId of ["HU", "RO", "BG"]) {
      // Background since #5702: registered and seeded as countries, outside
      // the full simulation.
      expect(tierFor("2027-default", countryId as "HU"), countryId).toBe("background");
      const entry = manifest.entries.find((row) => row.countryId === countryId);
      expect(entry?.legacyAccess, countryId).toBe("hidden");
      expect(entry?.status, countryId).not.toBe("dissolved");
    }
    for (const countryId of ["RU", "FR", "BR", "PL"]) {
      expect(tierFor("2027-default", countryId as "RU"), countryId).toBe("npp");
      const entry = manifest.entries.find((row) => row.countryId === countryId);
      expect(entry?.status, countryId).not.toBe("dissolved");
    }
    // These have 2027 country political seed paths. Keep their persisted
    // political substrate tied to the manifest.
    for (const countryId of ["PL", "HU", "RO", "RU", "FR", "BR"]) {
      for (const collection of ["states", "politicalParties", "statePartyOrg"]) {
        expect(
          await db.collection(collection).countDocuments({ countryId }),
          `${collection}.${countryId}`
        ).toBeGreaterThan(0);
      }
    }
    // Every successor country opens with its own national fiscal book.
    for (const countryId of ["RU", "FR", "BR", "PL", "HU", "RO", "BG"]) {
      expect(
        await db.collection("federalBudget").countDocuments({ countryId }),
        `federalBudget.${countryId}`
      ).toBe(1);
    }
  });

  it("seeds euro members with a single EUR denomination", async () => {
    for (const countryId of euroMembersAtYear(2027)) {
      const budget = await db.collection("federalBudget").findOne({ countryId });
      expect(budget?.currencyCode, `federalBudget.${countryId}`).toBe("EUR");
      const rate = await db
        .collection<{ _id: string; currencyCode?: string }>("exchangeRates")
        .findOne({ _id: countryId });
      expect(rate?.currencyCode, `exchangeRates.${countryId}`).toBe("EUR");
      if (countryId === "BG") {
        // The authored 2027 forecast anchors EUR 134.592B nominal GDP,
        // 35.5% debt/GDP and a 4.3% deficit/GDP.
        expect(budget?.gdp).toBe(134_592_000_000);
        expect(budget?.debt.principal / budget!.gdp).toBeCloseTo(0.355, 3);
        expect((budget!.spending.total - budget!.revenue.total) / budget!.gdp).toBeCloseTo(
          0.043,
          3
        );
      }
      expect(
        await db.collection("corporations").countDocuments({
          countryId,
          liquidCurrencyCode: { $ne: "EUR" },
        }),
        `corporations.${countryId}`
      ).toBe(0);
      expect(
        await db.collection("bonds").countDocuments({ countryId, currencyCode: { $ne: "EUR" } }),
        `bonds.${countryId}`
      ).toBe(0);
    }
  });

  it("does not scale a completed currency conversion twice", async () => {
    const before = await db.collection("federalBudget").findOne({ countryId: "IT" });
    const stateBefore = await db.collection("stateBudgets").findOne({ countryId: "IT" });
    expect(before).not.toBeNull();
    expect(stateBefore).not.toBeNull();
    const { applyEraCurrencyTopology } = await import("./applyEraCurrencyTopology");
    await applyEraCurrencyTopology(db, "2027-default", () => undefined);
    const after = await db.collection("federalBudget").findOne({ countryId: "IT" });
    const stateAfter = await db.collection("stateBudgets").findOne({ countryId: "IT" });
    expect(after?.gdp).toBe(before?.gdp);
    expect(stateAfter?.stateGdp).toBe(stateBefore?.stateGdp);
  });

  it("compares euro budgets in the persisted denomination", async () => {
    const { runConformanceChecks } = await import("@/lib/admin/seedDiagnostic/conformance");
    const result = await runConformanceChecks(db, { preset: "2027-default" });
    expect(
      result.checks.filter(
        (check) =>
          check.severity === "critical" &&
          /^budget\.(AT|BG|DE|ES|FI|FR|GR|IE|IT)\.(gdp|debt\.principal)$/.test(check.id)
      )
    ).toEqual([]);
  });
});
