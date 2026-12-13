import type { Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  loadSupplyStatement,
  loadSupplyStatements,
  type SupplyStatementRequest,
} from "./statement";

vi.mock("./config", () => ({ appropriationsStartTurn: () => 1 }));

describe("funding statement sources", () => {
  it("loads the payable owner for each jurisdiction and retains real enacted titles in a batch", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("gameState", [{ _id: "current", currentYear: 2027, currentTurn: 40 }]);
    memory.seed("federalBudget", [
      {
        _id: "federal",
        currencyCode: "USD",
        spending: {
          byCategory: { defense: 100, education: 130 },
          total: 260,
          stateGrants: 10,
          debtInterest: 20,
          supplyPrograms: [
            { programId: "us_defense_measure", annual: 100, category: "defense", protected: true },
          ],
        },
      },
      { _id: "DE", countryId: "DE", currencyCode: "DEM" },
    ]);
    memory.seed("enactedLaws", [
      {
        _id: "law",
        scope: "national",
        legislationTypeId: "us_defense_measure",
        title: "Armed Forces Act",
      },
    ]);
    memory.seed("legislationTypes", [{ _id: "us_defense_measure", name: "Defense spending" }]);
    memory.seed("stateBudgets", [
      { _id: "CA", spending: { byCategory: { schools: 55 }, total: 55 } },
      { _id: "HB", countryId: "DE", spending: { byCategory: { schools: 5000 }, total: 5000 } },
    ]);
    memory.seed("regionalBudgets", [
      { _id: "HB", countryId: "DE", totalBudget: 999, enactedBillCosts: 20, interestPayments: 5 },
    ]);
    const requests: SupplyStatementRequest[] = [
      { scope: { countryId: "DE", stateId: "HB" }, turn: 40 },
      {
        scope: { countryId: "US" },
        turn: 40,
        plan: { periodStart: 40, kind: "annual", lines: [] },
      },
      { scope: { countryId: "US", stateId: "CA" }, turn: 40 },
    ];
    const [regional, national, state] = await loadSupplyStatements(db, requests);
    expect(regional).toMatchObject({
      basis: "regional-budget",
      currencyCode: "DEM",
      baselineTotal: 25,
      currentTotal: 5,
    });
    expect(national).toMatchObject({
      asOfTurn: 40,
      fiscalYear: 2028,
      basis: "national-budget",
      currencyCode: "USD",
      baselineTotal: 260,
      currentTotal: 130,
      proposedTotal: 260,
    });
    expect(national.lines.find((l) => l.programId === "us_defense_measure")).toMatchObject({
      title: "Armed Forces Act",
      kind: "external",
    });
    expect(state).toMatchObject({ basis: "state-budget", baselineTotal: 55, currentTotal: 0 });
    expect(await loadSupplyStatement(db, { countryId: "UK" }, 40)).toMatchObject({
      complete: false,
      baselineTotal: null,
      currentTotal: null,
    });
  });
});
