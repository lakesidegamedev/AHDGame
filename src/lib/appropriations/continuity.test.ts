import { annualFundingOwners } from "./nationalFunding";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import type { Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { prepareBudgetContinuity } from "./continuity";
import { fiscalPeriod, grantSupply, supplyPercent, supplyStatus } from "./rules";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { ALL_COUNTRY_IDS } from "@/lib/constants/countries";

describe("opening budget votes", () => {
  it("applies a national vote once according to each country's active Cabinet accounts", async () => {
    const db = createInMemoryDb() as unknown as Db;
    const legislativeSupply = grantSupply(
      undefined,
      { kind: "annual", periodStart: 40, lines: [{ programId: "clinic", percent: 60 }] },
      40,
      40,
      "vote"
    );
    const budgets = [
      { _id: "federal", legislativeSupply },
      { _id: "CA", legislativeSupply },
    ];
    const state = {
      preset: "2027-default",
      resetWorldId: "world",
      metricsSystemVersion: "v2",
      cabinetSystemVersion: "v2",
      resetVersionSeeds: Object.fromEntries(
        Object.entries(RESET_V2_SEED_REVISION).map(([system, revision]) => [
          system,
          {
            worldId: "world",
            revision,
            sourceTurn: 1,
            completedAt: "done",
            verificationHash: "verified",
            countries: ["CA"],
          },
        ])
      ),
    };
    expect(await annualFundingOwners(db, budgets, 1, state)).toEqual(new Set(["CA"]));
    expect(await annualFundingOwners(db, budgets, 1, null)).toEqual(new Set());
  });

  it("protects all three ledgers exactly once and preserves every prior grant", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    const grant = grantSupply(
      undefined,
      { kind: "annual", periodStart: 40, lines: [{ programId: "clinic", percent: 63 }] },
      40,
      40,
      "voted"
    );
    memory.seed("federalBudget", [{ _id: "federal", legislativeSupply: grant }]);
    memory.seed("stateBudgets", [{ _id: "PA" }]);
    memory.seed("regionalBudgets", [{ _id: "WAL" }]);
    await prepareBudgetContinuity(db);
    await prepareBudgetContinuity(db);
    expect(memory.collection("federalBudget").docs[0]?.legislativeSupply).toEqual({
      ...grant,
      revision: grant.revision + 1,
      carryForwardOnLapse: true,
    });
    for (const name of ["stateBudgets", "regionalBudgets"]) {
      expect(memory.collection(name).docs[0]?.legislativeSupply).toEqual({
        revision: 0,
        grants: [],
        carryForwardOnLapse: true,
      });
    }
  });
  it.each(ALL_COUNTRY_IDS)("keeps %s funded through a late first vote", (countryId) => {
    const state = { revision: 0, grants: [], carryForwardOnLapse: true };
    const fiscal = getFiscalCalendarConfig(countryId).startTurnInYear;
    const start = 64;
    const deadline = fiscalPeriod(start, fiscal).nextPeriodStart;
    for (const turn of [deadline - 1, deadline, deadline + 48]) {
      expect(supplyStatus(state, turn, start, fiscal).status).not.toBe("shutdown");
      expect(supplyPercent(state, turn, start, fiscal, "operations", false)).toBe(100);
    }
  });
});
