import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { calculateFederalSpending } from "@/lib/budget/spending";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { buildColdWarUnionOpeningBudget } from "./data/coldWarUnionBalanceSheet";
import { seedColdWarOpeningFiscalSnapshot } from "./seedColdWarOpeningFiscalSnapshot";

describe("Soviet opening fiscal snapshot", () => {
  it("sets the approved opening amounts and leaves the next law-driven computation intact", async () => {
    const mem = createInMemoryDb();
    const opening = buildColdWarUnionOpeningBudget("1953-default");
    const prior = {
      ...opening,
      revenue: { ...opening.revenue, other: 7, total: 100 },
      spending: {
        ...opening.spending,
        byCategory: { health: 1 },
        stateGrants: 2,
        debtInterest: 3,
        total: 6,
      },
      surplus: 94,
    };
    mem.seed("federalBudget", [{ ...prior }]);
    await seedColdWarOpeningFiscalSnapshot(mem as unknown as Db, "1953-default", true);
    const saved = await federalBudgetCollection(mem as unknown as Db).findOne({ _id: "RU" });
    if (!saved) throw new Error("Missing saved budget");
    expect(saved.revenue.other).toBe(opening.revenue.other);
    expect(saved.revenue.total).toBe(100 - 7 + opening.revenue.other);
    expect(saved.spending.byCategory).toEqual(opening.spending.byCategory);
    expect(saved.spending.stateGrants).toBe(opening.spending.stateGrants);
    expect(saved.spending.debtInterest).toBe(3);
    expect(saved.surplus).toBe(saved.revenue.total - saved.spending.total);

    const db = createMockDb();
    db.collection("enactedLaws").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          legislationTypeId: "su_test_spending",
          countryId: "RU",
          scope: "national",
          budgetCategory: "health",
          budgetCost: 0,
          annualCostUsd: 200,
        },
      ]),
    });
    db.collection("states").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: "CEN", countryId: "RU", population: 1000 }]),
    });
    const next = await calculateFederalSpending(db as unknown as Db, saved, 3);
    expect(next.byCategory.health).toBeGreaterThan(0);
    expect(next.byCategory).not.toEqual(saved.spending.byCategory);
  });
  it.each([
    ["1953-default", false],
    ["1979-default", true],
    ["1991-default", true],
  ] as const)("does not rewrite %s without a fresh 1953 world", async (preset, fresh) => {
    const db = createMockDb();
    await seedColdWarOpeningFiscalSnapshot(db as unknown as Db, preset, fresh);
    expect(db.collection).not.toHaveBeenCalled();
  });
});
