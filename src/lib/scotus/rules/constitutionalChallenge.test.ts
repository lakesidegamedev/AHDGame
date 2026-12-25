import { describe, expect, it } from "vitest";
import {
  CONSTITUTIONAL_CHALLENGE_FILING_COOLDOWN_TURNS,
  computeJusticeChallengeAlignment,
  deriveGovernorOrderChallengeProfile,
  derivePacLawChallengeLean,
  hasChallengeStanding,
  isChallengeFilingOnCooldown,
  resolveChallengeStandingRole,
  suggestAutomatedJusticeVote,
  tallyConstitutionalChallengeVotes,
} from "./constitutionalChallenge";

describe("constitutionalChallenge rules", () => {
  describe("standing", () => {
    it("allows US congressional leadership, governors, party chairs, and affected PAC heads", () => {
      const base = {
        countryId: "US",
        isPartyChair: false,
        isSittingGovernor: false,
        isCongressionalLeader: false,
        isAffectedPacHead: false,
      };
      expect(hasChallengeStanding(base)).toBe(false);
      expect(resolveChallengeStandingRole(base)).toBeNull();

      expect(resolveChallengeStandingRole({ ...base, isPartyChair: true })).toBe("party_chair");
      expect(resolveChallengeStandingRole({ ...base, isSittingGovernor: true })).toBe("governor");
      expect(resolveChallengeStandingRole({ ...base, isCongressionalLeader: true })).toBe(
        "congressional_leader"
      );
      expect(resolveChallengeStandingRole({ ...base, isAffectedPacHead: true })).toBe("pac_head");
    });

    it("rejects non-US actors even when they hold a qualifying role", () => {
      expect(
        hasChallengeStanding({
          countryId: "UK",
          isPartyChair: true,
          isSittingGovernor: true,
          isCongressionalLeader: true,
          isAffectedPacHead: true,
        })
      ).toBe(false);
    });
  });

  describe("ideological alignment", () => {
    it("returns bounded deterministic alignment in [-1, 1]", () => {
      expect(
        computeJusticeChallengeAlignment(
          { economicLean: -4, socialLean: 0 },
          { axis: "economic", targetLean: -3 }
        )
      ).toBeCloseTo(0.48, 3);
      expect(
        computeJusticeChallengeAlignment(
          { economicLean: 5, socialLean: 0 },
          { axis: "economic", targetLean: -5 }
        )
      ).toBe(-1);
      expect(
        computeJusticeChallengeAlignment(
          { economicLean: 0, socialLean: 5 },
          { axis: "economic", targetLean: 3 }
        )
      ).toBe(0);
    });

    it("maps alignment to uphold, strike_down, or null abstention", () => {
      expect(
        suggestAutomatedJusticeVote(
          { economicLean: -3, socialLean: 0 },
          { axis: "economic", targetLean: -2 }
        )
      ).toBe("uphold");
      expect(
        suggestAutomatedJusticeVote(
          { economicLean: 3, socialLean: 0 },
          { axis: "economic", targetLean: -2 }
        )
      ).toBe("strike_down");
      expect(
        suggestAutomatedJusticeVote(
          { economicLean: 0, socialLean: 4 },
          { axis: "economic", targetLean: -2 }
        )
      ).toBeNull();
    });
  });

  describe("majority tally", () => {
    it("settles as struck_down once a strict majority votes to strike down", () => {
      const result = tallyConstitutionalChallengeVotes(
        [
          {
            seatNumber: 1,
            automated: false,
            economicLean: 0,
            socialLean: 0,
            playerVote: "strike_down",
          },
          {
            seatNumber: 2,
            automated: false,
            economicLean: 0,
            socialLean: 0,
            playerVote: "strike_down",
          },
          { seatNumber: 3, automated: false, economicLean: 0, socialLean: 0, playerVote: "uphold" },
        ],
        { axis: "economic", targetLean: -2 }
      );
      expect(result.outcome).toBe("struck_down");
      expect(result.requiredVotes).toBe(2);
      expect(result.tally.strikeDown).toBe(2);
      expect(result.tally.uphold).toBe(1);
    });

    it("stays pending when neither side has a majority and player seats remain unvoted", () => {
      const result = tallyConstitutionalChallengeVotes(
        [
          {
            seatNumber: 1,
            automated: false,
            economicLean: 0,
            socialLean: 0,
            playerVote: "strike_down",
          },
          { seatNumber: 2, automated: false, economicLean: 0, socialLean: 0 },
          { seatNumber: 3, automated: true, economicLean: -3, socialLean: 0 },
        ],
        { axis: "economic", targetLean: -2 }
      );
      expect(result.outcome).toBe("pending");
      expect(result.tally.automatedUphold).toBe(1);
      expect(result.tally.strikeDown).toBe(1);
      expect(result.tally.uphold).toBe(1);
    });

    it("breaks exact ties toward upheld once all seated justices have resolved", () => {
      const result = tallyConstitutionalChallengeVotes(
        [
          {
            seatNumber: 1,
            automated: false,
            economicLean: 0,
            socialLean: 0,
            playerVote: "strike_down",
          },
          { seatNumber: 2, automated: false, economicLean: 0, socialLean: 0, playerVote: "uphold" },
        ],
        { axis: "economic", targetLean: -2 }
      );
      expect(result.outcome).toBe("upheld");
    });

    it("returns pending on an empty bench", () => {
      const result = tallyConstitutionalChallengeVotes([], { axis: "economic", targetLean: -2 });
      expect(result.outcome).toBe("pending");
      expect(result.requiredVotes).toBe(0);
    });
  });

  describe("target lean derivation and cooldown", () => {
    it("scores stricter PAC laws negative and looser caps positive", () => {
      expect(
        derivePacLawChallengeLean({
          allowCorporatePacContributions: false,
          maxContributionAnchor: 50_000,
          perCycleContributionCapAnchor: 100_000,
        })
      ).toBeLessThan(0);
      expect(
        derivePacLawChallengeLean({
          allowCorporatePacContributions: true,
          maxContributionAnchor: 1_000_000,
          perCycleContributionCapAnchor: null,
        })
      ).toBeGreaterThan(0);
    });

    it("picks social axis when social shift dominates governor order", () => {
      const profile = deriveGovernorOrderChallengeProfile({
        effectDirection: 1,
        economicBefore: 0,
        economicAfter: 1,
        socialBefore: -2,
        socialAfter: 2,
      });
      expect(profile.axis).toBe("social");
      expect(profile.targetLean).toBe(4);
    });

    it("enforces filing cooldown turns", () => {
      expect(isChallengeFilingOnCooldown(null, 50)).toBe(false);
      expect(
        isChallengeFilingOnCooldown(50, 50 + CONSTITUTIONAL_CHALLENGE_FILING_COOLDOWN_TURNS - 1)
      ).toBe(true);
      expect(
        isChallengeFilingOnCooldown(50, 50 + CONSTITUTIONAL_CHALLENGE_FILING_COOLDOWN_TURNS)
      ).toBe(false);
    });
  });
});
