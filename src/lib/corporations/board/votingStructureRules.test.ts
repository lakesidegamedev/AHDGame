import { describe, expect, it } from "vitest";

import {
  classConsentVoterWeight,
  computeVotingStructureSuperShares,
  currentVotingStructureMultiplier,
  normalizeVotingStructureMultiplier,
  requiredConsentClass,
  tallyClassConsent,
  votingStructureChangeKind,
} from "./votingStructureRules";

describe("weighted voting rights governance rules", () => {
  it("classifies WVR changes and picks the affected consent class", () => {
    expect(normalizeVotingStructureMultiplier(null)).toBeNull();
    expect(normalizeVotingStructureMultiplier(1)).toBeNull();
    expect(normalizeVotingStructureMultiplier(4)).toBe(4);
    expect(normalizeVotingStructureMultiplier(11)).toBeUndefined();
    expect(currentVotingStructureMultiplier({ superShareMultiplier: 5 })).toBe(5);
    expect(currentVotingStructureMultiplier({})).toBeNull();

    expect(votingStructureChangeKind(null, 5)).toBe("adopt");
    expect(votingStructureChangeKind(3, 7)).toBe("increase");
    expect(votingStructureChangeKind(7, 3)).toBe("decrease");
    expect(votingStructureChangeKind(3, null)).toBe("remove");
    expect(votingStructureChangeKind(3, 3)).toBe("noop");

    expect(requiredConsentClass(null, 5)).toBe("common");
    expect(requiredConsentClass(3, 7)).toBe("common");
    expect(requiredConsentClass(7, 3)).toBe("weighted");
    expect(requiredConsentClass(3, null)).toBe("weighted");
    expect(requiredConsentClass(3, 3)).toBeNull();
  });

  it("counts class consent by a simple majority of votes cast", () => {
    const shareholders = [
      { characterId: "founder", shares: 100, superShares: 100 },
      { characterId: "commonA", shares: 300 },
      { characterId: "commonB", shares: 200 },
      { corporationId: "corp1", shares: 400 },
    ];

    expect(
      classConsentVoterWeight({ voterKey: "founder", shareholders, targetClass: "weighted" })
    ).toBe(100);
    expect(
      classConsentVoterWeight({ voterKey: "founder", shareholders, targetClass: "common" })
    ).toBe(0);
    expect(
      classConsentVoterWeight({ voterKey: "commonA", shareholders, targetClass: "common" })
    ).toBe(300);
    expect(
      classConsentVoterWeight({ voterKey: "corp:corp1", shareholders, targetClass: "common" })
    ).toBe(400);

    expect(
      tallyClassConsent({
        votes: { commonA: "yes", commonB: "no" },
        shareholders,
        targetClass: "common",
      })
    ).toEqual({ yesShares: 300, noShares: 200, totalCast: 500, passed: true });

    expect(
      tallyClassConsent({
        votes: { commonA: "yes", commonB: "no" },
        shareholders,
        targetClass: "weighted",
      })
    ).toEqual({ yesShares: 0, noShares: 0, totalCast: 0, passed: false });

    expect(
      tallyClassConsent({
        votes: {},
        shareholders,
        targetClass: "common",
      }).passed
    ).toBe(false);
  });

  it("consents only when the weighted class has no eligible holders", () => {
    const input = { votes: {}, targetClass: "weighted" } as const;
    expect(
      tallyClassConsent({ ...input, shareholders: [{ characterId: "common", shares: 100 }] }).passed
    ).toBe(true);
    expect(
      tallyClassConsent({
        ...input,
        shareholders: [{ characterId: "founder", shares: 100, superShares: 100 }],
      }).passed
    ).toBe(false);
  });

  it("marks only the CEO shares when adopting WVR and clears them on removal", () => {
    const holders = [
      { characterId: "ceo", shares: 100, superShares: 0 },
      { characterId: "other", shares: 400, superShares: 0 },
    ];
    expect(
      computeVotingStructureSuperShares(holders, {
        currentMultiplier: null,
        targetMultiplier: 5,
        ceoCharacterId: "ceo",
      })
    ).toEqual([100, 0]);

    expect(
      computeVotingStructureSuperShares(
        [
          { characterId: "ceo", shares: 100, superShares: 100 },
          { characterId: "other", shares: 400, superShares: 0 },
        ],
        { currentMultiplier: 5, targetMultiplier: 7, ceoCharacterId: "ceo" }
      )
    ).toEqual([100, 0]);

    expect(
      computeVotingStructureSuperShares(
        [
          { characterId: "ceo", shares: 100, superShares: 100 },
          { characterId: "other", shares: 400, superShares: 0 },
        ],
        { currentMultiplier: 5, targetMultiplier: null, ceoCharacterId: "ceo" }
      )
    ).toEqual([0, 0]);
  });
});
