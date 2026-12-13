import { describe, expect, it } from "vitest";
import type {
  ResetDepartmentAccountSnapshot,
  ResetDepartmentContinuitySnapshot,
} from "@/lib/resetFinance/rules/liveDepartmentAccount";
import { buildSupplyStatement, projectSupplyStatement } from "./statement";
import { nationalStatementBook, regionalStatementBook, stateStatementBook } from "./statementBooks";
import { departmentStatementBook } from "./statementDepartment";
import { suppliedSpendingTotal } from "./programFunding";

const calendar = { turn: 40, fiscalStart: 40, startTurn: 1, currencyCode: "USD", fiscalYear: 2028 };

describe("full spending statement", () => {
  it("includes the entire national book and applies only the voted change to the funded run rate", () => {
    const spending = {
      total: 985,
      byCategory: {
        healthcare: 300,
        pensions: 200,
        defense: 100,
        intelligence: 40,
        education: 80,
        other: -30,
      },
      stateGrants: 60,
      debtInterest: 120,
      supplyPrograms: [
        { programId: "clinics", category: "healthcare", annual: 75, protected: false },
        { programId: "military_acquisition", category: "defense", annual: 30, protected: true },
      ],
    };
    const base = buildSupplyStatement({ ...calendar, book: nationalStatementBook(spending) });
    expect(base.baselineTotal).toBe(985);
    expect(base.currentTotal).toBe(
      suppliedSpendingTotal(spending, { turn: 40, fiscalStart: 40, start: 1 })
    );
    expect(base.currentTotal).toBe(830);
    expect(base.lines.find((l) => l.id === "grants")).toMatchObject({
      kind: "external",
      baselineAnnual: 60,
    });
    expect(base.lines.find((l) => l.programId === "military_acquisition")).toMatchObject({
      kind: "external",
      currentAnnual: 30,
    });
    expect(base.lines.find((l) => l.id === "interest")).toMatchObject({
      currentAnnual: 120,
      editable: false,
    });
    expect(base.lines.find((l) => l.programId === "other")).toMatchObject({
      kind: "credit",
      currentAnnual: -30,
    });
    expect(base.lines.find((l) => l.id === "reconciliation")?.baselineAnnual).toBe(115);
    const amended = projectSupplyStatement(base, {
      kind: "annual",
      periodStart: 88,
      lines: [
        { programId: "clinics", percent: 50 },
        { programId: "education", percent: 150 },
      ],
    });
    expect(amended).toMatchObject({ fiscalYear: 2029, currentTotal: 830, proposedTotal: 987.5 });
    expect(amended.lines.reduce((n, l) => n + (l.proposedAnnual ?? 0), 0)).toBe(
      amended.proposedTotal
    );
    expect(
      projectSupplyStatement(amended, { kind: "continuation", periodStart: 40, lines: [] })
    ).toMatchObject({ currentTotal: 830, proposedTotal: 985, fiscalYear: 2028 });
  });

  it("keeps signed credits, missing sources and aggregate prices distinct from roundoff", () => {
    const sparse = buildSupplyStatement({
      ...calendar,
      book: nationalStatementBook(),
      programs: [{ programId: "clinic", title: "Clinic legislation", protected: false }],
    });
    expect(sparse).toMatchObject({ complete: false, baselineTotal: null, currentTotal: null });
    const filed = projectSupplyStatement(sparse, {
      periodStart: 40,
      kind: "annual",
      lines: [{ programId: "clinic", percent: 80 }],
    });
    expect(filed).toMatchObject({ unpricedChanges: true, proposedTotal: null });
    expect(filed.lines[0]).toMatchObject({ proposedAnnual: null, proposedPercent: 80 });
    const scale = 2 ** 40;
    const budget = nationalStatementBook({
      total: scale + 1,
      byCategory: { other: scale + 1 },
      supplyPrograms: [
        {
          programId: "education",
          annual: scale + 1.000244140625,
          category: "other",
          protected: false,
        },
      ],
    });
    expect(budget.lines.map((l) => l.id)).toEqual(["program:other:education:0"]);
    const signed = nationalStatementBook({ total: scale - 25, byCategory: { other: scale } });
    expect(signed.lines.at(-1)).toMatchObject({ baselineAnnual: -25, kind: "credit" });
  });

  it("chooses authorized state spending and uses the latest fixed debt interest", () => {
    const book = stateStatementBook({
      spending: { total: 90, interestPayments: 9, byCategory: { education: 0 } },
      authorizedSpending: {
        total: 120,
        byCategory: { education: 100 },
        resourceProspecting: 15,
        interestPayments: 5,
      },
      financing: { annualInterest: 10 },
    });
    const result = buildSupplyStatement({ ...calendar, book });
    expect(result).toMatchObject({ basis: "state-budget", baselineTotal: 125, currentTotal: 25 });
    expect(
      projectSupplyStatement(result, {
        periodStart: 40,
        kind: "annual",
        lines: [{ programId: "education", percent: 75 }],
      }).proposedTotal
    ).toBe(100);
  });

  it("uses regional enacted costs and shows the subsidy portion of the operating remainder only once", () => {
    const book = regionalStatementBook({
      enactedBillCosts: 101,
      subsidyCosts: 10,
      interestPayments: 4,
      programSettlements: {
        transit: {
          legislationTypeId: "transit",
          policyOptionId: "current",
          authorizedCost: 51,
          budgetCategory: "transportation",
        },
      },
    });
    const result = buildSupplyStatement({ ...calendar, book });
    expect(result).toMatchObject({ basis: "regional-budget", baselineTotal: 105, currentTotal: 4 });
    const amended = projectSupplyStatement(result, {
      kind: "annual",
      periodStart: 40,
      lines: [
        { programId: "transit", percent: 50 },
        { programId: "regionalOperations", percent: 80 },
      ],
    });
    expect(amended.proposedTotal).toBe(70);
    expect(amended.lines.find((l) => l.id === "regionalSubsidies")?.proposedAnnual).toBe(8);
  });

  it("reconciles the departmental authority, reserve, grants and interest without adding the published reference twice", () => {
    const account: ResetDepartmentAccountSnapshot = {
      _id: "US:health",
      worldId: "world-1",
      departmentId: "health",
      countryId: "US",
      controllingSeatId: "seat-health",
      openingAgencyNames: [],
      sourceTurn: 1,
      accruedThroughTurn: 39,
      lastAuthorityPaid: 0,
      grossAnnualClaim: 143,
      annualAuthority: 140,
      grantReservation: 3,
      balance: 0,
      encumbered: 0,
      arrears: 0,
      familyGrossAnnualDemand: { L02: 40, L20: 100 },
      familyGrantReservation: {},
      familyAnnualDemand: { L02: 40, L20: 100 },
      programAllocationPercents: {},
      lastProgramDelivery: {},
      externallySettled: false,
    };
    const external = {
      ...account,
      _id: "US:defense",
      departmentId: "defense",
      annualAuthority: 20,
      externallySettled: true,
      grantReservation: 0,
      familyAnnualDemand: { L48: 20 },
    };
    const reserve = {
      annualAuthority: 10,
      grantReservation: 7,
    } as ResetDepartmentContinuitySnapshot;
    const spending = { byCategory: { other: 400 }, stateGrants: 16, debtInterest: 5, total: 421 };
    const book = departmentStatementBook(spending, [account, external], reserve, []);
    const result = buildSupplyStatement({ ...calendar, book });
    expect(result).toMatchObject({
      baselineTotal: 185,
      currentTotal: 85,
      bookedReference: { total: 421 },
    });
    expect(result.lines.find((l) => l.programId === "L48")).toMatchObject({
      kind: "external",
      currentAnnual: 20,
    });
    expect(result.lines.find((l) => l.id === "grants")).toMatchObject({
      kind: "external",
      currentAnnual: 10,
    });
    expect(
      projectSupplyStatement(result, {
        kind: "annual",
        periodStart: 40,
        lines: [{ programId: "L20", percent: 50 }],
      }).proposedTotal
    ).toBe(135);
    expect(departmentStatementBook(spending, [], undefined, []).baselineTotal).toBeNull();
  });
});
