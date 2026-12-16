import { describe, expect, it } from "vitest";
import {
  defaultBondPayoffFundingSource,
  groupMergeDebtBlockMessage,
  planParentBondPayoff,
} from "./bondPayoff";

describe("subsidiary bond payoff rules", () => {
  it("defaults to parent cash when parent alone covers the full payoff", () => {
    expect(
      defaultBondPayoffFundingSource({
        externalFaceAnchor: 5_000_000,
        parentCashAnchor: 20_000_000,
        subsidiaryCashAnchor: 3_000_000,
      })
    ).toBe("parent");
  });

  it("defaults to subsidiary_first when parent alone falls short but combined cash covers it", () => {
    expect(
      defaultBondPayoffFundingSource({
        externalFaceAnchor: 5_000_000,
        parentCashAnchor: 3_000_000,
        subsidiaryCashAnchor: 4_000_000,
      })
    ).toBe("subsidiary_first");
  });

  it("reconciles subsidiary and parent contributions to exact total payoff", () => {
    const plan = planParentBondPayoff({
      externalFaceAnchor: 5_000_000,
      parentCashAnchor: 4_000_000,
      subsidiaryCashAnchor: 1_500_000,
      fundingSource: "subsidiary_first",
    });
    expect(plan.subsidiaryContributionAnchor).toBe(1_500_000);
    expect(plan.parentContributionAnchor).toBe(3_500_000);
    expect(plan.subsidiaryContributionAnchor + plan.parentContributionAnchor).toBe(
      plan.totalPayoffAnchor
    );
    expect(plan.canAfford).toBe(true);
    expect(plan.shortfallAnchor).toBe(0);
  });

  it("never drives negative subsidiary cash further negative under subsidiary_first", () => {
    const plan = planParentBondPayoff({
      externalFaceAnchor: 2_000_000,
      parentCashAnchor: 5_000_000,
      subsidiaryCashAnchor: -250_000,
      fundingSource: "subsidiary_first",
    });
    expect(plan.subsidiaryContributionAnchor).toBe(0);
    expect(plan.parentContributionAnchor).toBe(2_000_000);
    expect(plan.canAfford).toBe(true);
  });

  it("reports exact shortfall when available cash cannot cover the payoff", () => {
    const plan = planParentBondPayoff({
      externalFaceAnchor: 10_000_000,
      parentCashAnchor: 6_000_000,
      subsidiaryCashAnchor: 1_500_000,
      fundingSource: "subsidiary_first",
    });
    expect(plan.canAfford).toBe(false);
    expect(plan.shortfallAnchor).toBe(2_500_000);
  });

  it("separates bond, IMF, and negative cash merge blockers cleanly", () => {
    expect(
      groupMergeDebtBlockMessage({
        corpName: "Prairie Lantern Mining & Resources",
        bondCount: 2,
        bondDebtAnchor: 1_000_000,
        imfDebtAnchor: 0,
        liquidCapital: 500_000,
      })
    ).toContain("outstanding bonds");

    expect(
      groupMergeDebtBlockMessage({
        corpName: "Prairie Lantern Mining & Resources",
        bondCount: 0,
        bondDebtAnchor: 0,
        imfDebtAnchor: 500_000,
        liquidCapital: 500_000,
      })
    ).toContain("IMF facility");

    expect(
      groupMergeDebtBlockMessage({
        corpName: "Prairie Lantern Mining & Resources",
        bondCount: 0,
        bondDebtAnchor: 0,
        imfDebtAnchor: 0,
        liquidCapital: -10,
      })
    ).toContain("negative cash");

    expect(
      groupMergeDebtBlockMessage({
        corpName: "Prairie Lantern Mining & Resources",
        bondCount: 0,
        bondDebtAnchor: 0,
        imfDebtAnchor: 0,
        liquidCapital: 100,
      })
    ).toBeNull();
  });
});
