import { describe, expect, it } from "vitest";
import {
  computePlayerDealReliability,
  dealVoteForceForBill,
  evaluateDealOffer,
  evaluateDealSettlement,
} from "./nppDeals";
import {
  pledgePriorityDomains,
  projectBicameralPassage,
  selectMinimalWinningCoalition,
  shouldCoordinateNoConfidence,
} from "./bicameralWhipCount";
import type { NPP } from "@/lib/db/types/npp";
import type { WhipCountInput } from "@/lib/nppAutonomy/v6/rules/whipCount";
import {
  computeRaceCompetitivenessMultiplier,
  scaledSelfInterestPenalty,
} from "./competitiveCampaigning";
import {
  computeV7ShortageScaling,
  computeV7WorkforceWagePosture,
  evaluateV7TakeoverDefense,
  scoreV7TechNode,
  shouldV7RefinanceDebt,
} from "./smarterCorporations";

describe("v7 reciprocal deals", () => {
  const npp = {
    party: "1",
    personality: { loyalty: 55, ambition: 65, stubbornness: 50 },
    politicalMemory: [],
  };

  it("accepts a fair quid pro quo and rejects broken-promise abusers", () => {
    const good = evaluateDealOffer({
      npp,
      characterId: "p1",
      askKind: "bill_vote",
      offerKind: "sector_policy",
      ideologyPain: 20,
      offerMatchesInterest: true,
      relationshipScore: 30,
      playerReliability: computePlayerDealReliability(2, 0),
      currentTurn: 100,
    });
    expect(good.accepted).toBe(true);

    const abuser = evaluateDealOffer({
      npp,
      characterId: "p1",
      askKind: "bill_vote",
      offerKind: "sector_policy",
      ideologyPain: 20,
      offerMatchesInterest: true,
      relationshipScore: 30,
      playerReliability: computePlayerDealReliability(0, 3),
      currentTurn: 100,
    });
    expect(abuser.accepted).toBe(false);
    expect(abuser.reason).toContain("broken promises");
  });

  it("blocks extreme ideological flips even at max relationship", () => {
    const extreme = evaluateDealOffer({
      npp: { ...npp, personality: { loyalty: 50, ambition: 50, stubbornness: 80 } },
      characterId: "p1",
      askKind: "bill_vote",
      offerKind: "regional_support",
      ideologyPain: 95,
      offerMatchesInterest: false,
      relationshipScore: 100,
      playerReliability: 0,
      currentTurn: 100,
    });
    expect(extreme.accepted).toBe(false);
  });

  it("refuses primary withdrawal deals from defending incumbents", () => {
    const res = evaluateDealOffer({
      npp,
      characterId: "p1",
      askKind: "primary_withdraw",
      offerKind: "cabinet_consideration",
      ideologyPain: 0,
      offerMatchesInterest: true,
      relationshipScore: 80,
      playerReliability: 10,
      currentTurn: 100,
      isDefendingIncumbent: true,
    });
    expect(res.accepted).toBe(false);
  });

  it("applies deal vote commitment and settles kept vs broken promises", () => {
    const deal = {
      id: "d1",
      askKind: "bill_vote" as const,
      askTargetId: "bill-1",
      askDirection: "for" as const,
      askLabel: "Vote FOR Infrastructure Act",
      offerKind: "regional_support" as const,
      offerLabel: "Back regional transit funding",
      createdTurn: 100,
      deadlineTurn: 136,
      nppDelivered: true,
      playerDelivered: false,
      status: "active" as const,
    };
    expect(dealVoteForceForBill(deal, "bill-1")).toBe(75);
    expect(dealVoteForceForBill(deal, "bill-other")).toBe(0);

    const broken = evaluateDealSettlement({
      deal,
      characterId: "p1",
      currentTurn: 137,
      playerHonored: false,
    });
    expect(broken.nextStatus).toBe("broken");
    expect(broken.memoryEvent?.kind).toBe("deal_broken");

    const unfulfilledByNpp = evaluateDealSettlement({
      deal: { ...deal, nppDelivered: false },
      characterId: "p1",
      currentTurn: 101,
      playerHonored: true,
    });
    expect(unfulfilledByNpp.nextStatus).toBe("expired");
    expect(unfulfilledByNpp.relationshipDelta).toBe(0);
    expect(unfulfilledByNpp.memoryEvent).toBeNull();

    const kept = evaluateDealSettlement({
      deal,
      characterId: "p1",
      currentTurn: 120,
      playerHonored: true,
    });
    expect(kept.nextStatus).toBe("kept");
    expect(kept.memoryEvent?.kind).toBe("deal_kept");
  });
});

describe("v7 coalitions, pledges, campaigns, and smarter corporations", () => {
  it("picks the closest ideologically compatible minimal winning coalition", () => {
    const partners = selectMinimalWinningCoalition({
      leadParty: { partyId: "1", seats: 42, economic: -1, social: -1 },
      candidates: [
        { partyId: "2", seats: 12, economic: 0, social: -0.5 },
        { partyId: "3", seats: 35, economic: 4, social: 4 },
        { partyId: "4", seats: 11, economic: -2, social: -1.5 },
      ],
      majorityThreshold: 51,
    });
    expect(partners).toEqual(["2"]);
  });

  it("guards no-confidence coordination behind an anti-thrash cooldown", () => {
    expect(
      shouldCoordinateNoConfidence({
        lostMajority: true,
        governmentApproval: 30,
        turnsSinceLastMotion: 12,
        oppositionSeats: 40,
        majorityThreshold: 51,
      })
    ).toBe(false);
    expect(
      shouldCoordinateNoConfidence({
        lostMajority: true,
        governmentApproval: 30,
        turnsSinceLastMotion: 50,
        oppositionSeats: 40,
        majorityThreshold: 51,
      })
    ).toBe(true);
  });

  it("extracts deduplicated pledge priority domains", () => {
    expect(
      pledgePriorityDomains([
        { domain: "healthcare" },
        { policyDomain: "tax" },
        { domain: "healthcare" },
      ])
    ).toEqual(["healthcare", "tax"]);
  });

  it("rejects bills that pass the lower chamber but fail the upper chamber or hit an executive veto", () => {
    const leftNpp = {
      party: "1",
      homeState: "CA",
      policies: { economic: -4, social: -4 },
      personality: { loyalty: 70, ambition: 50, stubbornness: 50 },
    } as unknown as NPP;
    const rightNpp = {
      party: "2",
      homeState: "TX",
      policies: { economic: 4, social: 4 },
      personality: { loyalty: 70, ambition: 50, stubbornness: 50 },
    } as unknown as NPP;

    const lowerInput: WhipCountInput = {
      bill: {
        provisions: [
          {
            legislationTypeId: "tax",
            policyOptionId: "opt_left",
            effectDirection: -1,
            economic: -4,
            social: -3,
          },
        ],
      },
      legislationType: null,
      sponsorParty: "1",
      voters: [
        { npp: leftNpp, seats: 60 },
        { npp: rightNpp, seats: 40 },
      ],
      playerSeatsByParty: {},
      demographicsByState: new Map(),
      opposition: null,
      oppositionCoordination: 0,
    };

    const blockedInSenate = projectBicameralPassage({
      lowerInput,
      upperVoters: [
        { npp: leftNpp, seats: 40 },
        { npp: rightNpp, seats: 60 },
      ],
    });
    expect(blockedInSenate.canPass).toBe(false);
    expect(blockedInSenate.lowerFor).toBeGreaterThan(blockedInSenate.lowerAgainst);
    expect(blockedInSenate.upperAgainst).toBeGreaterThan(blockedInSenate.upperFor);

    const vetoed = projectBicameralPassage({
      lowerInput,
      upperVoters: [
        { npp: leftNpp, seats: 55 },
        { npp: rightNpp, seats: 45 },
      ],
      executivePartyId: "2",
      executiveEconomic: 4,
      executiveSocial: 4,
    });
    expect(vetoed.likelyVetoed).toBe(true);
    expect(vetoed.canOverrideVeto).toBe(false);
    expect(vetoed.canPass).toBe(false);
  });

  it("surges campaign spend in toss-ups and conserves cash in safe seats and blowouts", () => {
    const tossup = computeRaceCompetitivenessMultiplier({
      isCandidate: true,
      ownSupport: 48,
      strongestRivalSupport: 50,
      turnsToElection: 12,
    });
    const safe = computeRaceCompetitivenessMultiplier({
      isCandidate: true,
      ownSupport: 78,
      strongestRivalSupport: 45,
      turnsToElection: 12,
    });
    expect(tossup.classification).toBe("tossup");
    expect(tossup.campaignSpendMultiplier).toBeGreaterThan(1.5);
    expect(safe.classification).toBe("safe");
    expect(safe.campaignSpendMultiplier).toBeLessThan(0.6);
  });

  it("escalates repeat self-interested vote penalties", () => {
    const memory = [
      {
        kind: "self_interested_vote" as const,
        actorKind: "party" as const,
        actorId: "1",
        weight: -6,
        turn: 90,
        summary: "Voted holdings on energy subsidy",
      },
      {
        kind: "self_interested_vote" as const,
        actorKind: "party" as const,
        actorId: "1",
        weight: -6,
        turn: 95,
        summary: "Voted holdings on tariff",
      },
    ];
    expect(scaledSelfInterestPenalty(undefined, 100)).toBe(1);
    expect(scaledSelfInterestPenalty(memory, 100)).toBe(3);
  });

  it("breaks shortage stalls on sold-out unsaturated plants while protecting saturated/autopilot plants", () => {
    const booming = computeV7ShortageScaling({
      peakShortageScore: 6.5,
      fillRate: 0.98,
      isSaturated: false,
      autopilot: false,
      hasNoEnterableMarket: true,
    });
    expect(booming.active).toBe(true);
    expect(booming.stepMultiplier).toBe(1.6);
    expect(booming.deployFractionBonus).toBe(0.15);

    const saturated = computeV7ShortageScaling({
      peakShortageScore: 6.5,
      fillRate: 0.98,
      isSaturated: true,
      autopilot: false,
      hasNoEnterableMarket: true,
    });
    expect(saturated.active).toBe(false);
  });

  it("evaluates workforce wage bump, takeover defense, and debt refinancing cleanly", () => {
    expect(
      computeV7WorkforceWagePosture({
        marginPct: 22,
        soldShare: 0.96,
        peakShortageScore: 3.2,
        currentWageLevel: 1.0,
      })
    ).toBe(1.05);
    expect(
      evaluateV7TakeoverDefense({
        largestOutsideSharePct: 30,
        cashAboveFloorLocal: 500_000,
        floatFraction: 0.4,
        isPlayerControlled: false,
      }).defensiveBuybackActive
    ).toBe(true);
    expect(
      evaluateV7TakeoverDefense({
        largestOutsideSharePct: 30,
        cashAboveFloorLocal: 500_000,
        floatFraction: 0.4,
        isPlayerControlled: true,
      }).defensiveBuybackActive
    ).toBe(false);
    expect(shouldV7RefinanceDebt({ currentRatePct: 12, primeRatePct: 8, remainingTurns: 48 })).toBe(
      true
    );
    expect(shouldV7RefinanceDebt({ currentRatePct: 10, primeRatePct: 9, remainingTurns: 48 })).toBe(
      false
    );

    const inputNodeScore = scoreV7TechNode(
      { lane: "sector", cost: 10, effects: [{ kind: "inputEfficiency", pct: 0.08 }] },
      { inputPressure: 1.4, soldShare: 0.75, qualityLagging: false }
    );
    const outputNodeScore = scoreV7TechNode(
      { lane: "sector", cost: 20, effects: [{ kind: "plantOutput", pct: 0.04 }] },
      { inputPressure: 1.4, soldShare: 0.75, qualityLagging: false }
    );
    expect(inputNodeScore).toBeGreaterThan(outputNodeScore);
  });
});
