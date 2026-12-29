vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));

import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { getInitialNationalBudgetsForPreset } from "@/lib/seeds/reference/budgets";
import { loadModeledOpening } from "@/lib/resetVersions/seedModeledOpening";
import { checkUS2027Opening } from "../seedDiagnostic/us2027Opening";

const db = createInMemoryDb() as unknown as Db;
vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(async () => db),
  getMongoClient: vi.fn(async () => ({ db: () => ({ command: async () => ({}) }) })),
}));
beforeAll(async () => {
  const { initializeGameState } = await import("@/lib/turnSystem");
  await initializeGameState();
  await db
    .collection("gameState")
    .updateOne(
      { _id: "current" as never },
      { $set: { preset: "2027-default", startingYear: 2027, currentYear: 2027, currentTurn: 1 } }
    );
  const { bootstrapGameWorld } = await import("../bootstrapGameWorld");
  await bootstrapGameWorld({ db, preset: "2027-default", resetReference: true, log: () => {} });
}, 600_000);

describe("real US 2027 opening pipeline", () => {
  it("retains the seeded party roster so district qualification is exercised", async () => {
    expect(
      await db
        .collection("congressionalDistricts")
        .countDocuments({ countryId: "US", holderParty: "DEM" })
    ).toBe(256);
    expect(
      await db
        .collection("congressionalDistricts")
        .countDocuments({ countryId: "US", holderParty: "REP" })
    ).toBe(179);
  });
  it("passes population, fiscal composition, holder and calendar qualification", async () => {
    const checks = await checkUS2027Opening(db, "2027-default");
    expect(checks.filter((c) => c.severity === "critical")).toEqual([]);
    expect(checks.some((c) => c.id.endsWith("provenance") && c.severity === "warn")).toBe(true);
  });
  it("funds departments from the actual new-generation enacted law book", async () => {
    const opening = await loadModeledOpening(db, "2027-default", "test-world", 1);
    const accounts = opening.partition.accounts.filter((a) => a.countryId === "US");
    expect(accounts.filter((a) => a.annualAuthority > 0).length).toBeGreaterThan(5);
    const lawBoard = opening.fiscal.laws.find(
      (b) => b.countryId === "US" && b.scope === "national"
    )!;
    const sources = Object.values(lawBoard.references)
      .flatMap((r) => r.sourceComponents)
      .filter((s) => s.annualBooked > 0);
    expect(sources.some((s) => s.sourceId === "us.defense.armedForces.primary")).toBe(true);
    expect(new Set(sources.map((s) => s.sourceId)).size).toBe(sources.length);
    const treasury = opening.partition.continuity.find((r) => r.countryId === "US")!;
    const budget = await db.collection("federalBudget").findOne({ _id: "federal" as never });
    expect(
      accounts.reduce((sum, a) => sum + a.annualAuthority + a.grantReservation, 0) +
        treasury.annualAuthority +
        treasury.grantReservation
    ).toBe(Math.round(budget!.spending.total - budget!.spending.debtInterest));
  });
  it("retains the modeled fiscal composition through repeated real budget refreshes", async () => {
    const { refreshNationalBudgetRevenue } = await import("@/lib/budget/revenue");
    const authored = getInitialNationalBudgetsForPreset("2027-default").find(
      (b) => b.countryId === "US"
    )!;
    for (let n = 0; n < 2; n++) await refreshNationalBudgetRevenue(db, ["federal"]);
    const budget = await db.collection("federalBudget").findOne({ _id: "federal" as never });
    expect(budget!.spending.total - budget!.spending.debtInterest).toBeCloseTo(
      // The authored outlays already contain the aid booked on the grants line.
      authored.spending.total - authored.spending.debtInterest,
      0
    );
    expect(budget!.spending.stateGrants).toBeGreaterThan(0);
    expect(budget!.programCostsExcludeGrants).toBe(true);
    const checks = await checkUS2027Opening(db, "2027-default");
    expect(checks.filter((c) => c.severity === "critical")).toEqual([]);
  });
  it("replays calibration without losing the absolute scales for future bills", async () => {
    const { calibrateUS2027ProgramBook } = await import("./seedPoliticalLegislation");
    const before = await db.collection("federalBudget").findOne({ _id: "federal" as never });
    await calibrateUS2027ProgramBook(db, () => {});
    await calibrateUS2027ProgramBook(db, () => {});
    const after = await db.collection("federalBudget").findOne({ _id: "federal" as never });
    for (const [category, amount] of Object.entries(before!.spending.byCategory))
      expect(after!.spending.byCategory[category]).toBeCloseTo(amount as number, 0);
    for (const [category, scale] of Object.entries(before!.programCostScaleByCategoryBaseline))
      expect(after!.programCostScaleByCategoryBaseline[category]).toBeCloseTo(scale as number, 8);
  });
  it("opens Greece and Ukraine on their authored debt service without a runaway gap", async () => {
    for (const countryId of ["GR", "UKR"]) {
      const budget = await db.collection("federalBudget").findOne({ countryId });
      const authored = getInitialNationalBudgetsForPreset("2027-default").find(
        (b) => b.countryId === countryId
      )!;
      const bonds = await db.collection("bonds").find({ countryId, matured: false }).toArray();
      const coupon = bonds.reduce((sum, b) => sum + (b.totalIssued * b.couponRate) / 100, 0);
      expect(coupon / authored.spending.debtInterest).toBeCloseTo(1, 2);
      expect((budget!.revenue.total - budget!.spending.total) / budget!.gdp).toBeGreaterThan(-0.06);
    }
  });
  it("opens the UK, Japan, Germany and China close to balance and refits once", async () => {
    const { settlePendingProgramFits } = await import("@/lib/budget/openingProgramFit");
    const read = () =>
      db
        .collection("federalBudget")
        .find({ countryId: { $in: ["UK", "JP", "DE", "CN"] } })
        .toArray();
    const founding = await read();
    expect(founding).toHaveLength(4);
    for (const b of founding) {
      expect(b.openingProgramFitPending).toBe(true);
      expect(Math.abs(b.surplus / b.gdp)).toBeLessThan(0.02);
    }
    await db
      .collection("federalBudget")
      .updateMany({ countryId: "UK" }, { $mul: { "debt.interestRate": 1.5 } });
    await settlePendingProgramFits(db, 1);
    expect((await read()).every((b) => b.openingProgramFitPending)).toBe(true);
    await settlePendingProgramFits(db, 2);
    for (const b of await read()) {
      expect(b.openingProgramFitPending).toBeUndefined();
      expect(Math.abs(b.surplus / b.gdp)).toBeLessThan(0.02);
    }
  });
});
