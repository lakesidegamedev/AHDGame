import { describe, expect, it } from "vitest";
import {
  federalSupplyPackages,
  grantSupply,
  renewalPercent,
  supplyPercent,
  supplyStatus,
  validateSupplyPlan,
  type SupplyPlan,
  type SupplyState,
} from "../rules";
import { fiscalSupply, suppliedSpendingTotal } from "./programFunding";
import { buildSupplyStatement, projectSupplyStatement } from "./statement";
import { nationalStatementBook } from "./statementBooks";
import { US_APPROPRIATIONS, usAppropriationForProgram } from "@/lib/countries/us/appropriations";

const health = "us.health.outcomes.primary";
const farms = "us.sec.ruralDevelopment";
const diplomacy = "us.defense.diplomacy.primary";
const healthBill = usAppropriationForProgram(health);
const farmBill = usAppropriationForProgram(farms);
const year = 40;
const plan = (id: string, rate: number, periodStart = year): SupplyPlan => ({
  packageId: usAppropriationForProgram(id),
  periodStart,
  kind: "annual",
  lines: [{ programId: id, percent: rate }],
});
const rate = (state: SupplyState, turn: number, id: string) =>
  supplyPercent(state, turn, 1, year, id, false);

describe("US federal appropriations", () => {
  it("renews each bill independently and pays only the services with live authority", () => {
    expect(healthBill).not.toBe(farmBill);
    let state = grantSupply(undefined, plan(farms, 150), year, year, "farm");
    expect(federalSupplyPackages(state, year, 1, year)).toHaveLength(12);
    expect(supplyStatus(state, year, 1, year).status).toBe("partial");
    expect(rate(state, year, health)).toBe(0);
    expect(rate(state, year, farms)).toBe(150);
    const bridge: SupplyPlan = { ...plan(health, 100), kind: "continuation", lines: [] };
    state = grantSupply(state, bridge, year + 1, year, "health-cr");
    expect(rate(state, year + 4, health)).toBe(100);
    expect(rate(state, year + 5, health)).toBe(0);
    expect(rate(state, year + 5, farms)).toBe(150);
    const spending = {
      byCategory: { other: 80, healthcare: 160, pensions: 100 },
      debtInterest: 40,
      total: 380,
      supplyPrograms: [
        { programId: farms, category: "other", annual: 80, protected: false },
        { programId: health, category: "healthcare", annual: 160, protected: false },
      ],
    };
    const asOf = year + 5;
    const book = buildSupplyStatement({
      book: nationalStatementBook(spending),
      turn: asOf,
      fiscalStart: year,
      startTurn: 1,
      state,
      currencyCode: "USD",
      fiscalYear: 2028,
    });
    const cash = suppliedSpendingTotal(spending, fiscalSupply("US", state, asOf, 1, "national"));
    expect(book.currentTotal).toBe(cash);
    expect(cash).toBe(260);
    const draft = projectSupplyStatement(book, plan(health, 125));
    expect(draft.lines.map((line) => line.programId)).toEqual([health]);
    expect(draft).toMatchObject({ baselineTotal: 160, currentTotal: 0, proposedTotal: 200 });
    expect(draft.lines.reduce((sum, line) => sum + (line.proposedAnnual ?? 0), 0)).toBe(
      draft.proposedTotal
    );

    state = grantSupply(state, plan(health, 125), asOf, year, "health");
    expect(suppliedSpendingTotal(spending, fiscalSupply("US", state, asOf, 1, "national"))).toBe(
      cash + 200
    );
    for (const bill of US_APPROPRIATIONS) {
      if (bill.id !== farmBill && bill.id !== healthBill)
        state = grantSupply(
          state,
          {
            kind: "annual",
            periodStart: year,
            packageId: bill.id,
            lines: [],
          },
          asOf,
          year,
          bill.id
        );
    }
    expect(supplyStatus(state, asOf, 1, year)).toMatchObject({
      status: "funded",
      fundedThrough: 87,
    });
  });

  it("preserves each committee's historic settings across multi-year gaps and advance filings", () => {
    let state = grantSupply(undefined, plan(farms, 55), year, year, "farm");
    state = grantSupply(state, plan(health, 125), year, year, "health");
    for (let turn = 88; turn <= 280; turn += 48)
      state = grantSupply(state, plan(farms, 90, turn), turn, year, "farm" + turn);
    expect(renewalPercent(state, 280, 280, health, false)).toBe(125);
    expect(rate(state, 280, health)).toBe(0);
    state = grantSupply(
      state,
      { packageId: healthBill, periodStart: 328, kind: "annual", lines: [] },
      285,
      year,
      "advance"
    );
    state = grantSupply(state, plan(health, 25, 280), 290, year, "late");
    expect(rate(state, 328, health)).toBe(125);
    expect(rate(state, 328, farms)).toBe(0);
  });

  it("reads broad grants in old saves and honors an in-flight broad CR without shortening a signed bill", () => {
    const legacy: SupplyPlan = {
      kind: "annual",
      periodStart: year,
      lines: [
        { programId: health, percent: 60 },
        { programId: farms, percent: 25 },
      ],
    };
    const old = grantSupply(undefined, legacy, year, year, "old");
    expect(rate(old, year, health)).toBe(60);
    expect(rate(old, year, farms)).toBe(25);
    let state = grantSupply(
      old,
      { kind: "annual", periodStart: 88, packageId: farmBill, lines: [] },
      87,
      year,
      "farm"
    );
    const cr: SupplyPlan = { kind: "continuation", periodStart: 88, lines: [] };
    state = grantSupply(state, cr, 89, year, "pending-cr");
    expect(grantSupply(state, cr, 89, year, "pending-cr")).toBe(state);
    expect(rate(state, 92, health)).toBe(60);
    expect(rate(state, 93, health)).toBe(0);
    expect(rate(state, 93, farms)).toBe(25);
    expect(supplyStatus(state, 93, 1, year).status).toBe("partial");
  });

  it("refuses amendments from another bill and keeps old defense receipts scoped to the national ledger", () => {
    expect(
      validateSupplyPlan({ ...plan(farms, 80), packageId: healthBill }, year, 1, year, [
        { programId: farms, protected: false },
      ])
    ).toBeTruthy();
    const booked = {
      total: 120,
      byCategory: { defense: 120 },
      supplyPrograms: [{ programId: diplomacy, category: "defense", annual: 120, protected: true }],
    };
    expect(suppliedSpendingTotal(booked, fiscalSupply("US", undefined, year, 1, "national"))).toBe(
      0
    );
    expect(suppliedSpendingTotal(booked, fiscalSupply("US", undefined, year, 1, "regional"))).toBe(
      120
    );
    expect(suppliedSpendingTotal(booked, fiscalSupply("UK", undefined, year, 1, "national"))).toBe(
      120
    );
    const state = grantSupply(undefined, plan(diplomacy, 75), year, year, "diplomacy");
    expect(suppliedSpendingTotal(booked, fiscalSupply("US", state, year, 1, "national"))).toBe(90);
  });
});
