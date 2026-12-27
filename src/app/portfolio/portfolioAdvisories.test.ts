import { describe, expect, it, vi } from "vitest";
import { buildPortfolioAdvisories, type PortfolioAdvisoryInput } from "./portfolioAdvisories";

const healthy: PortfolioAdvisoryInput = {
  garnishedPerTurnInternal: 0,
  drawFrozen: false,
  arrearsTotal: 0,
  locOutstandingInternal: 200,
  locLimitInternal: 1000,
  unpaidTaxAnchor: 0,
  defaultedBondCount: 0,
  formatAmount: (n) => `$${n}`,
  onOpenSection: () => {},
};

describe("buildPortfolioAdvisories", () => {
  it("returns no advisories in a healthy portfolio", () => {
    expect(buildPortfolioAdvisories(healthy)).toEqual([]);
  });

  it("emits garnishment, arrears, defaulted bonds, and tax due signals", () => {
    const onOpenSection = vi.fn();
    const items = buildPortfolioAdvisories({
      ...healthy,
      garnishedPerTurnInternal: 45,
      arrearsTotal: 120,
      defaultedBondCount: 2,
      unpaidTaxAnchor: 50,
      onOpenSection,
    });
    expect(items.map((item) => item.id)).toEqual([
      "loc-garnishment",
      "loc-arrears",
      "defaulted-bonds",
      "unpaid-tax",
    ]);
    expect(items[0].tone).toBe("error");
    expect(items[0].summary).toContain("$45/turn");
    expect(items[3].actionLabel).toBe("Taxes →");
    items[0].onAction?.();
    items[2].onAction?.();
    items[3].onAction?.();
    expect(onOpenSection).toHaveBeenNthCalledWith(1, "loans");
    expect(onOpenSection).toHaveBeenNthCalledWith(2, "bonds");
    expect(onOpenSection).toHaveBeenNthCalledWith(3, "taxes");
  });

  it("emits frozen LOC advisory without arrears amount", () => {
    const items = buildPortfolioAdvisories({ ...healthy, drawFrozen: true });
    expect(items).toHaveLength(1);
    expect(items[0].summary).toContain("frozen");
  });

  it("emits high LOC utilization at 80% or above when not frozen/in arrears", () => {
    expect(buildPortfolioAdvisories({ ...healthy, locOutstandingInternal: 799 })).toEqual([]);
    const items = buildPortfolioAdvisories({ ...healthy, locOutstandingInternal: 800 });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("loc-utilization");
    expect(items[0].summary).toContain("80%");
  });
});
