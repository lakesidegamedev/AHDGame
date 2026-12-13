import type { Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import { loadSupplyPrograms, type SupplyScope } from "./programs";

function rows(db: MockDb, collection: string, values: unknown[]) {
  const cursor = { sort: () => cursor, toArray: async () => values };
  db.collection(collection).find.mockReturnValue(cursor);
}

function roster(db: MockDb, scope: SupplyScope) {
  return loadSupplyPrograms(db as unknown as Db, scope, 10);
}

function seedSystems(db: MockDb, legislation: string, cabinet: string) {
  db.collection("gameState").findOne.mockResolvedValue({
    resetWorldId: "world",
    preset: "1991-default",
    metricsSystemVersion: "v2",
    cabinetSystemVersion: cabinet,
    legislationSystemVersion: legislation,
    resetVersionSeeds: Object.fromEntries(
      (["metrics", "cabinet", "legislation"] as const).map((system) => [
        system,
        {
          worldId: "world",
          sourceTurn: 1,
          revision: RESET_V2_SEED_REVISION[system],
          completedAt: "ready",
          verificationHash: "ready",
        },
      ])
    ),
  });
}

describe("appropriations program eligibility", () => {
  it("exposes only the funded remainder and keeps transfers and external ledgers outside adjustments", async () => {
    const db = createMockDb();
    rows(db, "enactedLaws", [
      {
        legislationTypeId: "clinic",
        title: "Community clinics",
        annualCostUsd: 100,
        budgetCategory: "healthcare",
      },
      { legislationTypeId: "grant", title: "Municipal grant", annualCostUsd: 100, isGrant: true },
      {
        legislationTypeId: "intel",
        title: "Foreign intelligence",
        annualCostUsd: 100,
        budgetCategory: "intelligence",
      },
      { legislationTypeId: "revenue", title: "Tax", annualCostUsd: -100 },
    ]);
    db.collection("federalBudget").findOne.mockResolvedValue({
      spending: {
        byCategory: { healthcare: 100, education: 50, welfare: 50, defense: 80 },
        supplyPrograms: [
          { programId: "clinic", annual: 100, category: "healthcare", protected: false },
        ],
      },
    });
    expect(await roster(db, { countryId: "JP" })).toEqual([
      { programId: "clinic", title: "Community clinics", protected: false },
      { programId: "education", title: "Existing education services", protected: false },
      { programId: "welfare", title: "Existing welfare services", protected: true },
    ]);
  });

  it("prices the active regional option in its jurisdiction and ignores an unstamped foreign option", async () => {
    const db = createMockDb();
    rows(db, "statePolicies", [
      { legislationTypeId: "regional-clinic", policyOptionId: "expand", enactedTurn: 6 },
      { legislationTypeId: "regional-clinic", policyOptionId: "closed", enactedTurn: 3 },
      { legislationTypeId: "foreign", policyOptionId: "expand", enactedTurn: 6 },
    ]);
    rows(
      db,
      "legislationTypes",
      ["regional-clinic", "foreign"].map((id, i) => ({
        _id: id,
        countryScope: i ? "jp" : "uk",
        name: "Community clinic",
        budgetCategory: "healthcare",
        policyOptions: [
          { id: "closed", annualCostPerCapita: 0 },
          { id: "expand", annualCostPerCapita: 5 },
        ],
      }))
    );
    db.collection("states").findOne.mockResolvedValue({ gdp: 50, population: 200 });
    expect(await roster(db, { countryId: "UK", stateId: "LON" })).toEqual([
      { programId: "regional-clinic", title: "Community clinic", protected: false },
    ]);
    expect(db.collection("statePolicies").find).toHaveBeenCalledWith(
      expect.objectContaining({ stateId: "LON" }),
      expect.anything()
    );
  });

  it("identifies claims and residual operations by the dedicated regional owner's payment ids", async () => {
    const db = createMockDb();
    db.collection("stateBudgets").findOne.mockResolvedValue({
      spending: { byCategory: { other: 500 } },
    });
    db.collection("regionalBudgets").findOne.mockResolvedValue({
      enactedBillCosts: 300,
      programSettlements: {
        seed: {
          legislationTypeId: "opening-services:healthcare",
          policyOptionId: "opening",
          authorizedCost: 220,
        },
      },
    });
    expect(await roster(db, { countryId: "CA", stateId: "CA_ON" })).toEqual([
      {
        programId: "opening-services:healthcare",
        title: "Existing healthcare services",
        protected: true,
      },
      { programId: "regionalOperations", title: "Existing regional operations", protected: false },
    ]);
  });

  it("uses only the department's current funded families with Cabinet v2 and legislation v1", async () => {
    const db = createMockDb();
    seedSystems(db, "v1", "v2");
    rows(db, "resetDepartmentAccounts", [
      {
        _id: "agency",
        countryId: "US",
        familyAnnualDemand: { L19: 100, L02: 20, L53: 500, L20: 0 },
      },
    ]);
    rows(db, "enactedLaws", [{ legislationTypeId: "stale", title: "Stale", annualCostUsd: 100 }]);
    const programs = await roster(db, { countryId: "US" });
    expect(programs.map((p) => [p.programId, p.protected]).sort()).toEqual([
      ["L02", true],
      ["L19", false],
    ]);
    expect(db.collection("enactedLaws").find).not.toHaveBeenCalled();
  });

  it("uses national opening source owners and current replacement allocations with legislation v2 and Cabinet v1", async () => {
    const db = createMockDb();
    seedSystems(db, "v2", "v1");
    const ref = (fiscalRole: string, annualBooked: number, protectedTransfer = false) => ({
      sourceComponents: [
        {
          sourceId: "source",
          fiscalRole,
          annualBooked,
          replacementRestriction: protectedTransfer ? "protected-transfer" : undefined,
        },
      ],
    });
    db.collection("resetLawOpeningBoards").findOne.mockResolvedValue({
      references: {
        L19: ref("single-booked-owner", 100),
        L20: ref("single-booked-owner", 50, true),
        L22: ref("reference-only", 300),
        L26: ref("single-booked-owner", 100),
        L48: ref("single-booked-owner", 100),
      },
    });
    rows(db, "resetLawPrograms", [
      {
        country: "US",
        scope: "national",
        familyId: "L26",
        choice: "leave_to_states",
        annualAgencyAllocation: 0,
      },
      {
        country: "US",
        scope: "national",
        familyId: "L18",
        choice: "center",
        annualAgencyAllocation: 120,
        titleSnapshot: "Research and trials",
      },
    ]);
    const programs = await roster(db, { countryId: "US" });
    expect(programs.map((p) => [p.programId, p.protected]).sort()).toEqual([
      ["L18", false],
      ["L19", false],
      ["L20", true],
    ]);
    expect(programs.find((p) => p.programId === "L18")?.title).toBe("Research and trials");
    expect(db.collection("resetDepartmentAccounts").find).not.toHaveBeenCalled();
  });
});
