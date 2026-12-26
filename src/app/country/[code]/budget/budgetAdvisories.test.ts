import { describe, expect, it } from "vitest";
import { buildBudgetAdvisories, type BudgetAdvisoryInput } from "./budgetAdvisories";

const healthyMinister: BudgetAdvisoryInput = {
  countryId: "US",
  isLive: true,
  isFinanceMinister: true,
  useVotingDocket: true,
  revenueTotal: 1000,
  spendingTotal: 1010,
  ratioGdp: 1000,
  debtPrincipal: 500,
  debtCeiling: 1000,
  ceilingLabel: "Debt ceiling",
  treasuryCashLedgerEnabled: true,
  treasuryCashLocal: 200,
};

describe("buildBudgetAdvisories", () => {
  it("returns no advisories for public viewers even on severe deficit and debt", () => {
    expect(
      buildBudgetAdvisories({
        ...healthyMinister,
        isFinanceMinister: false,
        spendingTotal: 1200,
        debtPrincipal: 980,
        treasuryCashLocal: -50,
      })
    ).toEqual([]);
  });

  it("returns no advisories for historical snapshots", () => {
    expect(
      buildBudgetAdvisories({
        ...healthyMinister,
        isLive: false,
        spendingTotal: 1200,
        debtPrincipal: 980,
      })
    ).toEqual([]);
  });

  it("returns no advisories when fiscal indicators are healthy", () => {
    expect(buildBudgetAdvisories(healthyMinister)).toEqual([]);
  });

  it("emits debt ceiling, negative cash, and deficit advisories with accurate links", () => {
    const items = buildBudgetAdvisories({
      ...healthyMinister,
      spendingTotal: 1050,
      debtPrincipal: 920,
      treasuryCashLocal: -10,
    });
    expect(items.map((item) => item.id)).toEqual([
      "debt-ceiling",
      "negative-cash",
      "budget-deficit",
    ]);
    expect(items[0].tone).toBe("error");
    expect(items[0].summary).toContain("92.0%");
    expect(items[2].summary).toContain("-5.0% of GDP");
    expect(items[2].href).toBe("/country/us/budget/appropriations");
  });

  it("points deficit action to #budget-authoring when not using voting docket", () => {
    const items = buildBudgetAdvisories({
      ...healthyMinister,
      countryId: "UK",
      useVotingDocket: false,
      spendingTotal: 1030,
    });
    expect(items).toHaveLength(1);
    expect(items[0].href).toBe("#budget-authoring");
  });
});
