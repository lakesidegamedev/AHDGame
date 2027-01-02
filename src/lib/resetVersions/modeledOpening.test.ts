import { primaryMetricById } from "@/lib/resetMetrics/catalog";
import { driftProxyValue } from "@/lib/resetMetrics/rules/policyDrift";
import { modeledReachabilityIds } from "@/lib/resetMetrics/testing/metricReachability";
import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import {
  getInitialNationalBudgetsForPreset,
  generateDefaultEnactedLaws,
  generateStateBudgets,
} from "@/lib/seeds/reference/budgets";
import { getRegionCensusData } from "@/lib/seeds/regionCensusData";
import { synthesizeAgeSexVector } from "@/lib/demographics/seedSynthesis";
import { resetV2OpeningCountriesForPreset } from "./rules";
import { loadModeledOpening } from "./seedModeledOpening";
import {
  modeledSeedMetrics,
  modeledSeedRegions,
  metricNumbers,
  modeledCensusGaps,
} from "./modeledSeedInputs";
import { buildResetAuthorityClaims } from "@/lib/resetFinance/rules/authorityClaims";

function fixture(preset: string) {
  const db = createMockDb();
  const countries = resetV2OpeningCountriesForPreset(preset).filter(
    (c) => modeledCensusGaps(preset, c).length === 0
  );
  const states = countries.flatMap((c) => modeledSeedRegions(preset, c));
  const metrics = countries.flatMap((c) =>
    modeledSeedMetrics(preset, c).map((r) => ({ ...r, countryId: c }))
  );
  const demographics = states.map((s) => {
    const census = getRegionCensusData(s.countryId, s._id, preset)!;
    const values = metricNumbers(
      metrics.find((m) => m._id === s._id && m.countryId === s.countryId)!
    );
    return {
      _id: s._id,
      countryId: s.countryId,
      ages: synthesizeAgeSexVector({
        adultShares: {
          young: census.age.young ?? 0,
          mid: census.age.mid ?? 0,
          mature: census.age.mature ?? 0,
          senior: census.age.senior ?? 0,
        },
        medianAge: values["population.medianAge"]!,
        birthRate: values["population.birthRate"]!,
        population: s.population,
      }),
    };
  });
  const budgets = getInitialNationalBudgetsForPreset(preset).filter((b) =>
    countries.includes(b.countryId as "US")
  );
  const regional = generateStateBudgets(
    states.map((s) => ({
      id: s._id,
      countryId: s.countryId,
      population: s.population,
      gdp: s.gdp,
    })),
    2027
  );
  const rows: Record<string, unknown[]> = {
    states,
    federalBudget: budgets,
    stateBudgets: regional,
    macroMetrics: metrics,
    regionDemographics: demographics,
    enactedLaws: generateDefaultEnactedLaws(preset),
    militaryUnits: [],
  };
  for (const [name, docs] of Object.entries(rows))
    db.collection(name).find.mockReturnValue({ toArray: vi.fn().mockResolvedValue(docs) });
  return { db: db as unknown as Db, budgets, states };
}

describe("modeled preset v2 openings", () => {
  it("keeps the United Kingdom and Japan in the 2027 opening countries", async () => {
    for (const country of ["US", "UK", "JP", "CA"] as const) {
      expect(modeledCensusGaps("2027-default", country), country).toEqual([]);
    }
    const { db } = fixture("2027-default");
    const opening = await loadModeledOpening(db, "2027-default", "uk-jp-roster", 1);
    expect(opening.countries).toEqual(expect.arrayContaining(["US", "UK", "JP", "CA"]));
    expect(opening.unsupportedCountries).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ country: "UK" })])
    );
    expect(opening.unsupportedCountries).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ country: "JP" })])
    );
  });

  it("moves modeled outcomes across all thirteen Canadian regions using their own opening values", async () => {
    const { db } = fixture("2027-default");
    const opening = await loadModeledOpening(db, "2027-default", "canadian-response", 1);
    const boards = opening.metrics.filter((b) => b.countryId === "CA" && b.scope === "regional");
    expect(boards).toHaveLength(13);
    let cases = 0;
    for (const board of boards) {
      expect(board.regionId).toMatch(/^CA_/);
      for (const id of modeledReachabilityIds) {
        const value = board.observations[id]?.value;
        if (value == null) continue;
        const metric = primaryMetricById(id)!;
        const input = {
          metric,
          currentValue: value,
          openingValue: value,
          countryId: "CA" as const,
          year: 2027,
        };
        const favorable = driftProxyValue({ ...input, pressure: 0.5 });
        const adverse = driftProxyValue({ ...input, pressure: -0.5 });
        expect(Number.isFinite(favorable) && Number.isFinite(adverse), `${board._id}:${id}`).toBe(
          true
        );
        expect(
          favorable !== value || adverse !== value,
          `${board._id}:${id} blocked in both directions`
        ).toBe(true);
        cases++;
      }
    }
    expect(cases).toBeGreaterThan(300);
  });

  it("builds all Canadian boards and Cabinet accounts from the 2027 game seed", async () => {
    const { db } = fixture("2027-default");
    const opening = await loadModeledOpening(db, "2027-default", "canadian-world", 1);
    expect(opening.countries).toContain("CA");
    expect(opening.metrics.filter((b) => b.countryId === "CA")).toHaveLength(14);
    expect(opening.fiscal.laws.filter((b) => b.countryId === "CA")).toHaveLength(14);
    expect(opening.partition.accounts.filter((a) => a.countryId === "CA")).toHaveLength(19);
    const board = opening.fiscal.laws.find((b) => b.countryId === "CA" && b.scope === "national")!;
    expect(Object.keys(board.references)).toHaveLength(101);
    expect(Object.values(board.references).every((r) => r.country === "CA")).toBe(true);
    expect(
      opening.fiscal.regional
        .filter((b) => b.countryId === "CA")
        .every((b) => b.existingServicesByCategory !== undefined)
    ).toBe(true);
  });
  it("binds an off-anchor opening and its cohort inputs to the requested date", async () => {
    const { db, budgets } = fixture("2027-default");
    const opening = await loadModeledOpening(db, "2027-default", "off-anchor", 12, {
      year: 2027,
      week: 12,
    });
    for (const board of opening.metrics.filter((b) => b.scope === "regional")) {
      expect(board.sourceTurn).toBe(12);
      expect(board.modeledOpening?.year).toBe(2027);
      expect(Number.isFinite(board.modeledOpening?.birthRateIndex)).toBe(true);
      expect(Number.isFinite(board.modeledOpening?.migrationRate)).toBe(true);
      expect(board.modeledOpening?.life?.openingYears).toBe(board.observations["20"]!.value);
    }
    expect(
      opening.metrics.find((b) => b.countryId === "UK")?.modeledOpening?.sourceFiscalYear
    ).toBe(budgets.find((b) => b.countryId === "UK")?.fiscalYear);
  });
  it.each([
    "1953-default",
    "1979-default",
    "1999-default",
    "2007-default",
    "2019-default",
    "2023-default",
    "2027-default",
    "empty",
    "2019-no-parties",
  ])("conserves the %s seed books and builds complete country-scoped boards", async (preset) => {
    const { db, budgets, states } = fixture(preset);
    const opening = await loadModeledOpening(db, preset, "isolated-test", 1);
    expect(opening.metrics.filter((b) => b.scope === "regional")).toHaveLength(states.length);
    expect(opening.fiscal.laws).toHaveLength(states.length + opening.countries.length);
    for (const board of opening.metrics) {
      expect(board.modeledOpening?.preset).toBe(preset);
      for (const observation of Object.values(board.observations)) {
        if (board.countryId === "CA" && observation.metricId === "58") {
          expect(observation.status).toBe("proxy");
          expect(Number.isFinite(observation.value)).toBe(true);
          expect(observation.source).toContain("Statistics Canada 2025");
          expect(observation.source).not.toContain("US game");
          expect(observation.note).toContain("Commercial stocks are not public emergency reserves");
        } else expect(Number.isFinite(observation.value)).toBe(true);
      }
    }
    for (const budget of budgets) {
      const board = opening.fiscal.departments.find((b) => b.countryId === budget.countryId)!;
      expect(board.operating).toBe(
        Math.round(budget.spending.total - budget.spending.debtInterest)
      );
      const reserve = opening.partition.continuity.find((r) => r.countryId === budget.countryId)!;
      const accounts = opening.partition.accounts.filter((a) => a.countryId === budget.countryId);
      expect(
        accounts.reduce((s, a) => s + a.annualAuthority, 0) +
          reserve.annualAuthority +
          Math.round(budget.spending.stateGrants)
      ).toBe(board.operating);
      expect(() => buildResetAuthorityClaims(accounts, reserve, 2)).not.toThrow();
      const observed = opening.metrics.find(
        (b) => b.countryId === budget.countryId && b.scope === "national"
      )!;
      expect(observed.observations["10"]!.value).toBeCloseTo(
        (budget.debt.principal / budget.gdp) * 100
      );
    }
  });
});
