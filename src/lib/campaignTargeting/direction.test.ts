import { describe, expect, it } from "vitest";
import {
  AD_BONUS_CAP,
  campaignPrimaryScore,
  currentAdBonus,
  planAdPurchase,
  targetedAdBonuses,
  type CampaignCell,
} from "./rules";

const right = { economicLean: 3, socialLean: 3 };
const target = { dimension: "race", bucket: "white", stateId: "A" };
const cells: CampaignCell[] = [
  {
    id: "white",
    stateId: "A",
    share: 1,
    turnout: 50,
    ...right,
    buckets: { race: "white" },
    identities: { race: right },
  },
];

describe("support and oppose ad direction", () => {
  it("keeps support and oppose ads separate for the same target", () => {
    const support = planAdPurchase([], target, 10, 2, "support")!;
    const oppose = planAdPurchase(support, target, 10, 3, "oppose")!;
    expect(oppose).toHaveLength(2);
    expect(currentAdBonus(oppose, target, 10, "support")).toBeGreaterThan(0);
    expect(currentAdBonus(oppose, target, 10, "oppose")).toBeGreaterThan(0);
  });

  it("produces a negative bonus for an opposing ad and a lower score", () => {
    const oppose = planAdPurchase([], target, 10, 4, "oppose")!;
    const bonuses = targetedAdBonuses(cells, right, oppose, "A", 10);
    expect(bonuses.white).toBeLessThan(0);
    expect(bonuses.white).toBeGreaterThanOrEqual(-AD_BONUS_CAP);
    expect(campaignPrimaryScore(70, bonuses.white, 8)).toBeLessThan(70);
  });

  it("still produces a positive bonus for existing support ads", () => {
    const support = planAdPurchase([], target, 10, 4)!;
    const bonuses = targetedAdBonuses(cells, right, support, "A", 10);
    expect(bonuses.white).toBeGreaterThan(0);
    expect(bonuses.white).toBeLessThanOrEqual(AD_BONUS_CAP);
  });
});
