import { describe, expect, it } from "vitest";
import {
  NPP_MEMORY_HALF_LIFE_TURNS,
  NPP_MEMORY_MAX_EVENTS,
  buildCareerHeadline,
  countRecentMemoryKind,
  decayedMemoryWeight,
  deriveTopTies,
  memoryAffinityForActor,
  recordMemoryEvent,
} from "./politicalMemory";
import {
  V7_WHIP_TRUST_MULT_MAX,
  V7_WHIP_TRUST_MULT_MIN,
  buildHardWhipStrainEvent,
  computeWhipTrustContext,
  shouldRecordHardWhipStrain,
} from "./whipperTrust";
import { buildPartyWingProfiles, computePartyWingPushback, nppWingDivergence } from "./partyWings";

describe("v7 political memory", () => {
  it("decays weights purely at read time without periodic writes", () => {
    const event = {
      kind: "cabinet_fired" as const,
      actorKind: "character" as const,
      actorId: "char1",
      weight: -20,
      turn: 100,
      summary: "Removed from cabinet",
    };
    expect(decayedMemoryWeight(event, 100)).toBe(-20);
    expect(decayedMemoryWeight(event, 100 + NPP_MEMORY_HALF_LIFE_TURNS)).toBe(-10);
    expect(decayedMemoryWeight(event, 100 + NPP_MEMORY_HALF_LIFE_TURNS * 5)).toBe(0);
  });

  it("bounds stored events to NPP_MEMORY_MAX_EVENTS and deduplicates same-turn entries", () => {
    let memory = recordMemoryEvent(
      undefined,
      {
        kind: "deal_kept",
        actorKind: "character",
        actorId: "c1",
        weight: 16,
        turn: 10,
        summary: "Honored deal",
      },
      10
    );
    memory = recordMemoryEvent(
      memory,
      {
        kind: "deal_kept",
        actorKind: "character",
        actorId: "c1",
        weight: 16,
        turn: 10,
        summary: "Honored deal updated",
      },
      10
    );
    expect(memory).toHaveLength(1);

    for (let i = 0; i < 15; i++) {
      memory = recordMemoryEvent(
        memory,
        {
          kind: "bill_ally",
          actorKind: "character",
          actorId: `c${i + 2}`,
          weight: 8,
          turn: 20 + i,
          summary: `Allied on bill ${i}`,
        },
        35
      );
    }
    expect(memory.length).toBeLessThanOrEqual(NPP_MEMORY_MAX_EVENTS);
  });

  it("derives allies, rivals, and readable career headlines", () => {
    const memory = [
      {
        kind: "deal_kept" as const,
        actorKind: "character" as const,
        actorId: "ally1",
        weight: 16,
        turn: 100,
        summary: "Honored regional transit deal",
      },
      {
        kind: "deal_broken" as const,
        actorKind: "character" as const,
        actorId: "rival1",
        weight: -26,
        turn: 105,
        summary: "Broke tariff vote promise",
      },
      {
        kind: "hard_whip_strain" as const,
        actorKind: "party" as const,
        actorId: "1",
        weight: -8,
        turn: 108,
        summary: "Hard-whipped against convictions",
      },
      {
        kind: "hard_whip_strain" as const,
        actorKind: "party" as const,
        actorId: "1",
        weight: -8,
        turn: 110,
        summary: "Hard-whipped again",
      },
    ];
    expect(memoryAffinityForActor(memory, "character", "ally1", 110)).toBeGreaterThan(10);
    expect(memoryAffinityForActor(memory, "character", "rival1", 110)).toBeLessThan(-20);
    expect(countRecentMemoryKind(memory, "hard_whip_strain", 110, 96)).toBe(2);

    const ties = deriveTopTies(memory, 110);
    expect(ties.allies[0]?.actorId).toBe("ally1");
    expect(ties.rivals[0]?.actorId).toBe("rival1");

    const headline = buildCareerHeadline(
      {
        personality: { loyalty: 35, ambition: 60, stubbornness: 75 },
        policies: { economic: 3, social: 2 },
        politicalInfluence: 55,
        favorability: 60,
        politicalMemory: memory,
      },
      110
    );
    expect(headline).toContain("Independent-minded maverick");
    expect(headline).toContain("wary after broken promises");
    expect(headline).toContain("frustrated by heavy party whipping");
  });
});

describe("v7 whipper trust (Southern conservative Democrat scenario)", () => {
  const southernDem = {
    party: "1",
    personality: { loyalty: 55, ambition: 50, stubbornness: 60 },
    politicalMemory: [] as ReturnType<typeof recordMemoryEvent>,
  };

  it("resists an AYE whip on a left-wing bill when whipper trust is neutral", () => {
    const res = computeWhipTrustContext({
      npp: southernDem,
      whipDirection: "for",
      ideologyForce: -75,
      districtForce: -45,
      whipperRelationshipScore: 0,
      whipperCharacterId: "chair1",
      currentTurn: 200,
      wingDivergence: 2.5,
    });
    expect(res.ideologyDistrictClash).toBe(120);
    expect(res.immediateWhipAdjustment).toBeLessThan(-20);
    expect(res.crossPressureTrustMultiplier).toBeLessThan(1);
  });

  it("raises compliance when the NPP genuinely trusts and has good history with the whipper", () => {
    const trustedDem = {
      ...southernDem,
      politicalMemory: [
        {
          kind: "deal_kept" as const,
          actorKind: "character" as const,
          actorId: "chair1",
          weight: 16,
          turn: 195,
          summary: "Honored farm-belt amendment",
        },
        {
          kind: "endorsed_ally" as const,
          actorKind: "character" as const,
          actorId: "chair1",
          weight: 12,
          turn: 190,
          summary: "Backed re-election",
        },
      ],
    };
    const neutral = computeWhipTrustContext({
      npp: southernDem,
      whipDirection: "for",
      ideologyForce: -60,
      districtForce: -30,
      whipperRelationshipScore: 0,
      whipperCharacterId: "chair1",
      currentTurn: 200,
    });
    const trusted = computeWhipTrustContext({
      npp: trustedDem,
      whipDirection: "for",
      ideologyForce: -60,
      districtForce: -30,
      whipperRelationshipScore: 80,
      whipperCharacterId: "chair1",
      currentTurn: 200,
    });
    expect(trusted.crossPressureTrustMultiplier).toBeGreaterThan(
      neutral.crossPressureTrustMultiplier
    );
    expect(trusted.immediateWhipAdjustment).toBeGreaterThanOrEqual(
      neutral.immediateWhipAdjustment + 15
    );
    expect(trusted.crossPressureTrustMultiplier).toBeLessThanOrEqual(V7_WHIP_TRUST_MULT_MAX);
  });

  it("collapses whip compliance when the whipper burned the NPP previously", () => {
    const burnedDem = {
      ...southernDem,
      politicalMemory: [
        {
          kind: "deal_broken" as const,
          actorKind: "character" as const,
          actorId: "chair1",
          weight: -26,
          turn: 195,
          summary: "Broke deal on tax bill",
        },
        {
          kind: "cabinet_fired" as const,
          actorKind: "character" as const,
          actorId: "chair1",
          weight: -22,
          turn: 192,
          summary: "Dismissed from cabinet",
        },
      ],
    };
    const res = computeWhipTrustContext({
      npp: burnedDem,
      whipDirection: "for",
      ideologyForce: -50,
      districtForce: -20,
      whipperRelationshipScore: -60,
      whipperCharacterId: "chair1",
      currentTurn: 200,
    });
    expect(res.crossPressureTrustMultiplier).toBeGreaterThanOrEqual(V7_WHIP_TRUST_MULT_MIN);
    expect(res.crossPressureTrustMultiplier).toBeLessThan(0.65);
    expect(res.immediateWhipAdjustment).toBeLessThan(-30);
  });

  it("flags hard-whip strain only when a hard whip overrides strong conviction", () => {
    expect(
      shouldRecordHardWhipStrain({
        mode: "hard",
        whipDirection: "for",
        ideologyForce: -40,
        districtForce: -25,
        resolvedVote: "for",
      })
    ).toBe(true);
    expect(
      shouldRecordHardWhipStrain({
        mode: "soft",
        whipDirection: "for",
        ideologyForce: -40,
        districtForce: -25,
        resolvedVote: "for",
      })
    ).toBe(false);
    const ev = buildHardWhipStrainEvent({
      whipperCharacterId: "chair1",
      partyId: "1",
      billTitle: "National Health Expansion",
      turn: 205,
    });
    expect(ev.kind).toBe("hard_whip_strain");
    expect(ev.actorId).toBe("chair1");
  });
});

describe("v7 autonomous party wings", () => {
  it("coordinates pushback when a 3+ member ideological wing faces an opposing party bill", () => {
    const roster = [
      { countryId: "US" as const, party: "1", policies: { economic: -3, social: -3 } },
      { countryId: "US" as const, party: "1", policies: { economic: -3, social: -2 } },
      { countryId: "US" as const, party: "1", policies: { economic: -2, social: -2 } },
      { countryId: "US" as const, party: "1", policies: { economic: -2, social: -2 } },
      { countryId: "US" as const, party: "1", policies: { economic: 1.5, social: 1 } },
      { countryId: "US" as const, party: "1", policies: { economic: 2, social: 1.5 } },
      { countryId: "US" as const, party: "1", policies: { economic: 2.5, social: 2 } },
    ];
    const profiles = buildPartyWingProfiles(roster);
    const demProfile = profiles.get("US:1");
    expect(demProfile?.rightWingCount).toBe(3);

    const rightWingMember = { party: "1", policies: { economic: 2, social: 1.5 }, factionId: null };
    expect(nppWingDivergence(rightWingMember, demProfile)).toBeGreaterThan(2);

    const pushback = computePartyWingPushback({
      npp: rightWingMember,
      profile: demProfile,
      sponsorParty: "1",
      billIdeologyForce: -70,
      hasPlayerCaucus: false,
    });
    expect(pushback).toBeLessThan(-10);

    // Never interferes when a player caucus manages the member.
    expect(
      computePartyWingPushback({
        npp: rightWingMember,
        profile: demProfile,
        sponsorParty: "1",
        billIdeologyForce: -70,
        hasPlayerCaucus: true,
      })
    ).toBe(0);
  });
});
