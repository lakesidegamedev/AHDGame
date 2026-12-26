import { describe, expect, it } from "vitest";
import { AD_BONUS_CAP, planAdPurchase } from "@/lib/campaignTargeting/rules";
import {
  RECORD_ATTACK_AD_EFFECTIVENESS_MULTIPLIER,
  applyRecordAttackAdMultiplier,
  evaluateRecordAttackAd,
  formatRecordAttackHeadline,
  isEnactedBillStatus,
  resolveCandidateVoteOnBill,
} from "./recordAttackAd";

describe("recordAttackAd rules", () => {
  it("recognizes enacted bill statuses", () => {
    expect(isEnactedBillStatus("signed")).toBe(true);
    expect(isEnactedBillStatus("ratified")).toBe(true);
    expect(isEnactedBillStatus("active")).toBe(false);
    expect(isEnactedBillStatus("failed")).toBe(false);
    expect(isEnactedBillStatus("vetoed")).toBe(false);
  });

  it("resolves votes across origin, other chamber, veto override, and override ballots with latest-ballot precedence", () => {
    expect(
      resolveCandidateVoteOnBill(
        {
          status: "signed",
          title: "Energy Act",
          votes: { c1: "for" },
        },
        "c1"
      )
    ).toBe("for");

    expect(
      resolveCandidateVoteOnBill(
        {
          status: "signed",
          title: "Energy Act",
          otherChamberVotes: { npp_abc: "against" },
        },
        "npp_abc"
      )
    ).toBe("against");

    expect(
      resolveCandidateVoteOnBill(
        {
          status: "signed",
          title: "Override Act",
          votes: { c1: "for" },
          vetoOverrideVotes: { c1: "against" },
        },
        "c1"
      )
    ).toBe("against");

    expect(
      resolveCandidateVoteOnBill(
        {
          status: "signed",
          title: "State Act",
          votes: { c1: "for" },
          overrideVotes: { c1: "abstain" },
        },
        "c1"
      )
    ).toBeNull();
  });

  it("rejects non-oppose ads, missing/unpassed bills, and unrecorded/abstain votes", () => {
    const passedBill = {
      status: "signed",
      title: "Clean Water Act",
      votes: { c1: "for", c2: "abstain" },
    };

    expect(
      evaluateRecordAttackAd({
        direction: "support",
        bill: passedBill,
        voterKey: "c1",
      }).ok
    ).toBe(false);

    expect(
      evaluateRecordAttackAd({
        direction: "oppose",
        bill: null,
        voterKey: "c1",
      }).ok
    ).toBe(false);

    expect(
      evaluateRecordAttackAd({
        direction: "oppose",
        bill: { status: "active", title: "Pending Act", votes: { c1: "for" } },
        voterKey: "c1",
      }).ok
    ).toBe(false);

    expect(
      evaluateRecordAttackAd({
        direction: "oppose",
        bill: passedBill,
        voterKey: "c2",
      }).ok
    ).toBe(false);

    expect(
      evaluateRecordAttackAd({
        direction: "oppose",
        bill: passedBill,
        voterKey: "c3",
      }).ok
    ).toBe(false);
  });

  it("approves valid oppose ads citing passed bill votes and formats a wire headline", () => {
    const result = evaluateRecordAttackAd({
      direction: "oppose",
      bill: {
        status: "signed",
        title: "Highway Tax Act",
        otherChamberVotes: { c1: "against" },
      },
      voterKey: "c1",
      groupName: "Citizens Watch",
      targetName: "Sen. Rivera",
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.vote).toBe("against");
      expect(result.voteLabel).toBe("Nay");
      expect(result.multiplier).toBe(RECORD_ATTACK_AD_EFFECTIVENESS_MULTIPLIER);
      expect(result.headline).toContain("Citizens Watch");
      expect(result.headline).toContain("Sen. Rivera");
      expect(result.headline).toContain("Nay");
      expect(result.headline).toContain("Highway Tax Act");
    }

    expect(
      formatRecordAttackHeadline({
        billTitle: "Farm Bill",
        voteLabel: "Yea",
      })
    ).toContain("Yea");
  });

  it("applies the bounded multiplier to marginal ad bonus without exceeding AD_BONUS_CAP", () => {
    const target = { stateId: "OH", dimension: "race", bucket: "white" };
    const planned = planAdPurchase([], target, 10, 5, "oppose");
    expect(planned).not.toBeNull();
    const boosted = applyRecordAttackAdMultiplier(
      planned!,
      [],
      target,
      10,
      RECORD_ATTACK_AD_EFFECTIVENESS_MULTIPLIER
    );
    expect(boosted[0].bonus).toBeCloseTo(0.06, 6);

    const nearCapBase = [
      { ...target, direction: "oppose" as const, bonus: AD_BONUS_CAP - 0.02, lastPurchaseTurn: 10 },
    ];
    const nearCapPlanned = planAdPurchase(nearCapBase, target, 10, 5, "oppose");
    expect(nearCapPlanned).not.toBeNull();
    const nearCapBoosted = applyRecordAttackAdMultiplier(
      nearCapPlanned!,
      nearCapBase,
      target,
      10,
      RECORD_ATTACK_AD_EFFECTIVENESS_MULTIPLIER
    );
    expect(nearCapBoosted[0].bonus).toBe(AD_BONUS_CAP);
  });
});
