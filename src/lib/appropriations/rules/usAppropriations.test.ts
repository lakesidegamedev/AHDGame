import { describe, expect, it } from "vitest";
import { grantSupply } from "../rules";
import { fundedDefenseAccrualBase } from "./defenseAccrual";
import { fiscalSupply, suppliedSpendingTotal } from "./programFunding";
import { buildSupplyStatement, projectSupplyStatement } from "./statement";
import { nationalStatementBook } from "./statementBooks";
import {
  US_APPROPRIATIONS,
  statementForUSAppropriation,
  usAppropriationForProgram,
} from "@/lib/countries/us/appropriations";

const military = "us.defense.armedForces.primary";
const diplomacy = "us.defense.diplomacy.primary";
const disaster = "us.sec.civilDefense";
const records = [
  { programId: military, category: "defense", annual: 60, protected: true },
  { programId: diplomacy, category: "defense", annual: 30, protected: true },
  { programId: disaster, category: "defense", annual: 10, protected: true },
];
const spending = {
  byCategory: { defense: 100 },
  supplyPrograms: records,
  debtInterest: 15,
  stateGrants: 5,
  total: 120,
};
const state = grantSupply(
  undefined,
  { periodStart: 40, packageId: "state-foreign-operations", kind: "annual", lines: [] },
  40,
  40,
  "state-act"
);

describe("US federal spending jurisdictions", () => {
  it("routes shared-ledger programs and reviewed families by durable program id", () => {
    expect(new Set(US_APPROPRIATIONS.map((p) => p.id)).size).toBe(12);
    expect(
      [military, diplomacy, disaster, "L54", "opening-services:publicTransit"].map(
        usAppropriationForProgram
      )
    ).toEqual([
      "defense",
      "state-foreign-operations",
      "homeland-security",
      "state-foreign-operations",
      "transportation-hud",
    ]);
    expect(usAppropriationForProgram("new_unclassified_account")).toBe("financial-services");
  });

  it("reconciles all twelve plus standing authority and keeps each filed bill within its own account", () => {
    const statement = buildSupplyStatement({
      book: nationalStatementBook(spending, true),
      currencyCode: "USD",
      fiscalYear: 2028,
      state,
      turn: 40,
      startTurn: 1,
      fiscalStart: 40,
    });
    const amounts = US_APPROPRIATIONS.map(
      (p) => statementForUSAppropriation(statement, p.id).baselineTotal
    );
    expect(amounts.reduce<number>((a, b) => a + (b ?? 0), 0)).toBe(100);
    expect(statementForUSAppropriation(statement, null).baselineTotal).toBe(20);
    const filed = projectSupplyStatement(statement, {
      kind: "annual",
      periodStart: 40,
      packageId: "defense",
      lines: [{ programId: military, percent: 150 }],
    });
    expect(filed.lines.map((l) => l.programId)).toEqual([military]);
    expect(filed.proposedTotal).toBe(90);
  });

  it("distinguishes an empty account from a program without a separate price", () => {
    const book = buildSupplyStatement({
      book: nationalStatementBook(spending, true),
      programs: [
        { programId: "us.sec.agriculturalParity", title: "Farm support", protected: false },
      ],
      currencyCode: "USD",
      fiscalYear: 2028,
      turn: 40,
      startTurn: 1,
      fiscalStart: 40,
    });
    expect(statementForUSAppropriation(book, "agriculture")).toMatchObject({
      complete: false,
      baselineTotal: null,
    });
    expect(statementForUSAppropriation(book, "legislative-branch")).toMatchObject({
      complete: true,
      baselineTotal: 0,
    });
  });

  it("funds diplomacy without a military deposit and keeps the existing non-US treatment", () => {
    const fed = fiscalSupply("US", state, 40, 1, "national");
    expect(suppliedSpendingTotal(spending, fed)).toBe(50);
    expect(fundedDefenseAccrualBase(100, records, fed)).toBe(0);
    const funded = grantSupply(
      state,
      {
        kind: "annual",
        periodStart: 40,
        packageId: "defense",
        lines: [{ programId: military, percent: 150 }],
      },
      41,
      40,
      "defense-act"
    );
    const after = fiscalSupply("US", funded, 41, 1, "national");
    expect(suppliedSpendingTotal(spending, after)).toBe(140);
    expect(fundedDefenseAccrualBase(100, records, after)).toBe(90);
    expect(
      fundedDefenseAccrualBase(100, records, fiscalSupply("UK", undefined, 41, 1, "national"))
    ).toBe(100);
    expect(fundedDefenseAccrualBase(100, records, undefined)).toBe(100);
  });
});
