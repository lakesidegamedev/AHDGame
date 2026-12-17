import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAC_RULES,
  anchorToLocalAmount,
  localToAnchorAmount,
  pacRulesForCountry,
} from "./config";
import {
  clampDisbursementPct,
  disbursementPayouts,
  distributeProRata,
  votingPowerShares,
  type ContributionWeight,
} from "./contributions";
import { headVoteTally, totalVotingPower, winningHeadCandidate } from "./governance";
import {
  applyScrutinyIncrease,
  decayScrutiny,
  isRestrictedAtTurn,
  scrutinyAppearanceAfterAction,
} from "./scrutiny";
import {
  canSpendActionBudget,
  canSpendWithinCap,
  corporateTargetDonation,
  nextActionBudget,
} from "./spending";
import {
  classificationForOffer,
  consolidateSwayForce,
  isSwayBallotClosed,
  relationshipAfterSwayOutcome,
  relationshipBlocksOffer,
  relationshipMultiplier,
  swayForceForOffer,
} from "./sway";
import { establishedGroupTemplates } from "./defaults";

describe("pac country config", () => {
  it("falls back to the shared defaults for countries without overrides", () => {
    expect(pacRulesForCountry("fr")).toEqual(DEFAULT_PAC_RULES);
    expect(pacRulesForCountry("us")).toEqual(DEFAULT_PAC_RULES);
  });

  it("converts anchors to local amounts with whole local units", () => {
    expect(anchorToLocalAmount(1000, 1.25)).toBe(1250);
    expect(anchorToLocalAmount(1000, 0)).toBe(0);
    expect(localToAnchorAmount(1250, 1.25)).toBe(1000);
  });

  it("seeds established PACs in the United States only", () => {
    expect(establishedGroupTemplates("US").length).toBeGreaterThan(0);
    expect(establishedGroupTemplates("FR")).toEqual([]);
  });
});

describe("pac contributions and disbursements", () => {
  const contributions: ContributionWeight[] = [
    { contributorKind: "character", contributorId: "p1", totalContributed: 600 },
    { contributorKind: "character", contributorId: "p2", totalContributed: 400 },
    { contributorKind: "corporation", contributorId: "c1", totalContributed: 1000 },
  ];

  it("clamps the disbursement slider into the configured cap", () => {
    expect(clampDisbursementPct(0.25, 1)).toBe(0.25);
    expect(clampDisbursementPct(2, 1)).toBe(1);
    expect(clampDisbursementPct(-1, 1)).toBe(0);
    expect(clampDisbursementPct(Number.NaN, 1)).toBe(0);
  });

  it("pays disbursements pro-rata to player donors and never to corporations", () => {
    const result = disbursementPayouts(1000, 0.5, 1, contributions);
    expect(result.pool).toBe(500);
    expect(result.payouts).toEqual([
      { characterId: "p1", amount: 300 },
      { characterId: "p2", amount: 200 },
    ]);
    expect(result.payouts.some((payout) => payout.characterId === "c1")).toBe(false);
  });

  it("returns no payout when only corporations contributed", () => {
    const result = disbursementPayouts(1000, 1, 1, [
      { contributorKind: "corporation", contributorId: "c1", totalContributed: 1000 },
    ]);
    expect(result.pool).toBe(1000);
    expect(result.payouts).toEqual([]);
  });

  it("distributes pro-rata with deterministic whole-unit rounding", () => {
    const payouts = distributeProRata(100, [
      { id: "b", weight: 1 },
      { id: "a", weight: 1 },
      { id: "c", weight: 1 },
    ]);
    expect(payouts.reduce((sum, payout) => sum + payout.amount, 0)).toBe(100);
    expect(payouts.map((payout) => payout.characterId)).toEqual(["a", "b", "c"]);
  });

  it("never distributes more than the cash available, even across many small shares", () => {
    const donors = Array.from({ length: 10 }, (_, i) => ({
      contributorKind: "character" as const,
      contributorId: `p${i}`,
      totalContributed: 100,
    }));
    const { pool, payouts } = disbursementPayouts(100, 1, 1, donors, 6);
    expect(pool).toBe(6);
    expect(payouts).toEqual(
      donors.slice(0, 6).map(({ contributorId }) => ({
        characterId: contributorId,
        amount: 1,
      }))
    );
  });

  it("reports voting power shares across players and corporations", () => {
    const shares = votingPowerShares(contributions);
    expect(shares.reduce((sum, share) => sum + share.share, 0)).toBeCloseTo(1);
    expect(shares[0].contributorId).toBe("c1");
    expect(shares[0].share).toBeCloseTo(0.5);
  });
});

describe("pac rolling head vote", () => {
  const contributions: ContributionWeight[] = [
    { contributorKind: "character", contributorId: "v1", totalContributed: 400 },
    { contributorKind: "character", contributorId: "v2", totalContributed: 300 },
    { contributorKind: "corporation", contributorId: "c1", totalContributed: 300 },
  ];
  const eligible = new Set(["candidateA", "candidateB"]);

  it("weights votes by current contribution totals and requires a threshold majority", () => {
    const tally = headVoteTally(
      [
        { voterKind: "character", voterId: "v1", candidateCharacterId: "candidateA" },
        { voterKind: "corporation", voterId: "c1", candidateCharacterId: "candidateA" },
      ],
      contributions,
      eligible
    );
    expect(tally.get("candidateA")).toBe(700);
    const total = totalVotingPower(contributions);
    expect(total).toBe(1000);
    expect(winningHeadCandidate(tally, total, 0.5)).toBe("candidateA");
    expect(winningHeadCandidate(tally, total, 0.75)).toBeNull();
  });

  it("drops votes for non-member candidates and zero-weight voters", () => {
    const tally = headVoteTally(
      [
        { voterKind: "character", voterId: "v1", candidateCharacterId: "outsider" },
        { voterKind: "character", voterId: "v2", candidateCharacterId: "candidateA" },
      ],
      contributions,
      eligible
    );
    expect(tally.get("outsider")).toBeUndefined();
    expect(winningHeadCandidate(tally, 1000, 0.5)).toBeNull();
  });
});

describe("pac scrutiny", () => {
  it("caps scrutiny at 100 and triggers a timed restriction at the threshold", () => {
    expect(applyScrutinyIncrease(95, 20)).toBe(100);
    const appearance = scrutinyAppearanceAfterAction(55, 10, 60, 120, 24);
    expect(appearance).toEqual({ scrutiny: 65, restrictedUntilTurn: 144 });
    expect(isRestrictedAtTurn(appearance.restrictedUntilTurn, 143)).toBe(true);
    expect(isRestrictedAtTurn(appearance.restrictedUntilTurn, 144)).toBe(false);
  });

  it("decays scrutiny every turn", () => {
    expect(decayScrutiny(10, 2)).toBe(8);
    expect(decayScrutiny(1, 5)).toBe(0);
  });
});

describe("pac spending limits", () => {
  it("enforces race caps and action budgets", () => {
    expect(canSpendWithinCap(100, 50, 200)).toBe(true);
    expect(canSpendWithinCap(180, 30, 200)).toBe(false);
    expect(canSpendActionBudget(3, 3)).toBe(true);
    expect(canSpendActionBudget(2, 3)).toBe(false);
    expect(nextActionBudget(45, 10, 50)).toBe(50);
  });

  it("computes fixed and percent corporate target donations within caps", () => {
    expect(
      corporateTargetDonation({
        liquidCapital: 100_000,
        mode: "fixed",
        amount: 500,
        percent: 0,
        percentCap: 0.01,
        maxLocal: 1000,
      })
    ).toBe(500);
    expect(
      corporateTargetDonation({
        liquidCapital: 100_000,
        mode: "percent",
        amount: 0,
        percent: 0.04,
        percentCap: 0.01,
        maxLocal: 1000,
      })
    ).toBe(1000);
    expect(
      corporateTargetDonation({
        liquidCapital: 10_000,
        mode: "percent",
        amount: 0,
        percent: 0.01,
        percentCap: 0.01,
        maxLocal: 5000,
      })
    ).toBe(100);
  });
});

describe("pac bill sway rules", () => {
  it("scales sway force by anchor spend and relationship", () => {
    const neutral = swayForceForOffer({
      anchorAmount: 5000,
      anchorsPerForcePoint: 1000,
      maxForce: 20,
      relationshipScore: 50,
    });
    expect(neutral).toBeCloseTo(5, 5);
    const trusted = swayForceForOffer({
      anchorAmount: 5000,
      anchorsPerForcePoint: 1000,
      maxForce: 20,
      relationshipScore: 100,
    });
    expect(trusted).toBeGreaterThan(neutral);
    expect(relationshipMultiplier(0)).toBe(0.5);
    expect(relationshipMultiplier(100)).toBe(1.5);
  });

  it("caps combined offers and resists them when a whip pulls the other way", () => {
    expect(consolidateSwayForce([{ direction: "for", force: 15 }], 0, 20)).toBe(15);
    expect(
      consolidateSwayForce(
        [
          { direction: "for", force: 18 },
          { direction: "for", force: 18 },
        ],
        0,
        20
      )
    ).toBe(20);
    const resisted = consolidateSwayForce([{ direction: "for", force: 20 }], -80, 20);
    expect(resisted).toBe(12);
  });

  it("waits for the named ballot to close before settling an offer", () => {
    expect(
      classificationForOffer({
        mode: "conditional",
        direction: "for",
        status: "active",
        vote: "for",
        ballotClosed: false,
      })
    ).toBe("pending");
    expect(
      classificationForOffer({
        mode: "conditional",
        direction: "for",
        status: "active",
        vote: "for",
        ballotClosed: true,
      })
    ).toBe("completed");
    expect(
      classificationForOffer({
        mode: "conditional",
        direction: "for",
        status: "active",
        vote: "against",
        ballotClosed: true,
      })
    ).toBe("refunded_broken");
    expect(
      classificationForOffer({
        mode: "upfront",
        direction: "for",
        status: "active",
        vote: "against",
        ballotClosed: true,
      })
    ).toBe("broken");
    expect(
      classificationForOffer({
        mode: "conditional",
        direction: "for",
        status: "active",
        vote: null,
        ballotClosed: true,
      })
    ).toBe("refunded_expired");
    expect(
      classificationForOffer({
        mode: "conditional",
        direction: "for",
        status: "pending",
        vote: null,
        ballotClosed: true,
      })
    ).toBe("expired_unaccepted");
  });

  it("closes only the ballot named by the offer when its status or deadline ends", () => {
    const now = new Date("2026-01-02T00:00:00Z");
    expect(
      isSwayBallotClosed({
        status: "active",
        ballotField: "votes",
        votingEndsOnTurn: 5,
        currentTurn: 4,
        now,
      })
    ).toBe(false);
    expect(
      isSwayBallotClosed({
        status: "active",
        ballotField: "votes",
        votingEndsOnTurn: 5,
        currentTurn: 5,
        now,
      })
    ).toBe(true);
    expect(
      isSwayBallotClosed({
        status: "active_other",
        ballotField: "votes",
        otherChamberVotingEndsOnTurn: 10,
        currentTurn: 4,
        now,
      })
    ).toBe(true);
    expect(
      isSwayBallotClosed({
        status: "active_both",
        ballotField: "otherChamberVotes",
        votingEndsOnTurn: 2,
        otherChamberVotingEndsOnTurn: 8,
        currentTurn: 4,
        now,
      })
    ).toBe(false);
    expect(
      isSwayBallotClosed({
        status: "active_both",
        ballotField: "votes",
        votingEndsOnTurn: 2,
        otherChamberVotingEndsOnTurn: 8,
        currentTurn: 4,
        now,
      })
    ).toBe(true);
  });

  it("updates relationships for completion, broken pledges, and blocks low scores", () => {
    const rules = DEFAULT_PAC_RULES;
    expect(relationshipAfterSwayOutcome(50, "completed", rules)).toBe(55);
    expect(relationshipAfterSwayOutcome(50, "broken", rules)).toBe(25);
    expect(relationshipAfterSwayOutcome(50, "refunded_broken", rules)).toBe(40);
    expect(relationshipBlocksOffer(10, rules)).toBe(true);
    expect(relationshipBlocksOffer(20, rules)).toBe(false);
  });
});
