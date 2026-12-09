// src/lib/actions/recommendations.test.ts
import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import { REST_ACTION_COST } from "@/lib/actions";
import type { Character } from "@/lib/db/types/character";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PartyBudget } from "@/lib/db/types/partyBudget";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { fundraiseYieldAnchor } from "@/lib/actions/rules";
import { orgBuildCashPrice } from "@/lib/politicalStrength/buildOrgFunding";
import { BUILD_ORG_BASE_PS_COST } from "@/lib/politicalStrength/strengthConstants";
import {
  checkStatThresholds,
  compareMarketPosition,
  checkPartyActions,
  checkGettingStarted,
  generateRecommendations,
} from "./recommendations";
import type { CorpMarketPosition } from "./recommendations";

// Helper to create a minimal character
function createCharacter(overrides: Partial<Character> = {}): Character {
  return {
    _id: new ObjectId(),
    userId: new ObjectId(),
    name: "Test Character",
    homeState: "GA",
    actions: 50,
    funds: 100_000,
    cashOnHand: 50_000,
    politicalInfluence: 25,
    favorability: 55,
    infamy: 0,
    donorBaseLevel: 1,
    party: null,
    currentOffice: null,
    avatarUrl: "https://example.com/pfp.jpg",
    profileHeaderImageUrl: "https://example.com/header.jpg",
    countryId: "US" as const,
    ...overrides,
  } as Character;
}

describe("checkStatThresholds", () => {
  it("returns no recommendations for healthy stats", () => {
    const character = createCharacter({
      actions: 50,
      funds: 500_000,
      politicalInfluence: 50,
      favorability: 60,
      donorBaseLevel: 2,
    });
    const recs = checkStatThresholds(character, "GA");
    expect(recs.length).toBe(0);
  });

  it("flags action hoarding when above 100 AP", () => {
    const character = createCharacter({ actions: 150 });
    const recs = checkStatThresholds(character, "GA");
    const hoardingRec = recs.find((r) => r.id.includes("actions-hoarding"));
    expect(hoardingRec).toBeDefined();
    expect(hoardingRec?.priority).toBe("high");
    expect(hoardingRec?.why).toContain("150");
    expect(hoardingRec?.why).toContain("100");
  });

  it("flags critically low actions", () => {
    const character = createCharacter({ actions: 3 });
    const recs = checkStatThresholds(character, "GA");
    const lowRec = recs.find((r) => r.id.includes("actions-low"));
    expect(lowRec).toBeDefined();
    expect(lowRec?.priority).toBe("critical");
    // The advisor quotes the same zero rest cost the effect charges.
    expect(lowRec?.action.type).toBe("rest");
    expect(lowRec?.action.estimatedCost).toEqual({ ap: REST_ACTION_COST, funds: 0 });
  });

  it("flags low favorability", () => {
    const character = createCharacter({ favorability: 35 });
    const recs = checkStatThresholds(character, "GA");
    const favRec = recs.find((r) => r.id.includes("favorability-low"));
    expect(favRec).toBeDefined();
    expect(favRec?.priority).toBe("high");
  });

  it("flags critically low favorability", () => {
    const character = createCharacter({ favorability: 25 });
    const recs = checkStatThresholds(character, "GA");
    const favRec = recs.find((r) => r.id.includes("favorability-low"));
    expect(favRec).toBeDefined();
    expect(favRec?.priority).toBe("critical");
  });

  it("flags low influence", () => {
    const character = createCharacter({ politicalInfluence: 10 });
    const recs = checkStatThresholds(character, "GA");
    const infRec = recs.find((r) => r.id.includes("influence-low"));
    expect(infRec).toBeDefined();
    expect(infRec?.priority).toBe("high");
  });

  it("flags critically low funds with donor base", () => {
    const character = createCharacter({ funds: 10_000, donorBaseLevel: 2 });
    const recs = checkStatThresholds(character, "GA");
    const fundsRec = recs.find((r) => r.id.includes("funds-critical"));
    expect(fundsRec).toBeDefined();
    expect(fundsRec?.priority).toBe("critical");
    expect(fundsRec?.action.type).toBe("fundraise");
  });

  it("quotes the shared stat-scaled fundraise yield", () => {
    const character = createCharacter({ funds: 10_000, donorBaseLevel: 2 });
    const recs = checkStatThresholds(character, "GA");
    const fundsRec = recs.find((r) => r.id.includes("funds-critical"));
    expect(fundsRec?.action.estimatedBenefit).toBe(
      `+$${fundraiseYieldAnchor(character).toLocaleString()}`
    );
    const strong = createCharacter({
      funds: 10_000,
      donorBaseLevel: 2,
      stats: { fundraising: 10 } as Character["stats"],
    });
    const strongRecs = checkStatThresholds(strong, "GA");
    const strongRec = strongRecs.find((r) => r.id.includes("funds-critical"));
    expect(strongRec?.action.estimatedBenefit).toBe(
      `+$${fundraiseYieldAnchor(strong).toLocaleString()}`
    );
    expect(strongRec?.action.estimatedBenefit).not.toBe(fundsRec?.action.estimatedBenefit);
  });

  it("flags critically low funds without donor base", () => {
    const character = createCharacter({ funds: 10_000, donorBaseLevel: 0 });
    const recs = checkStatThresholds(character, "GA");
    const fundsRec = recs.find((r) => r.id.includes("funds-critical-no-donor"));
    expect(fundsRec).toBeDefined();
    expect(fundsRec?.priority).toBe("critical");
    expect(fundsRec?.action.type).toBe("buildDonorBase");
  });

  it("flags low funds (not critical)", () => {
    const character = createCharacter({ funds: 50_000, donorBaseLevel: 1 });
    const recs = checkStatThresholds(character, "GA");
    const fundsRec = recs.find((r) => r.id.includes("funds-low"));
    expect(fundsRec).toBeDefined();
    expect(fundsRec?.priority).toBe("medium");
  });

  it("suggests converting cash when high cash, low funds", () => {
    const character = createCharacter({ cashOnHand: 500_000, funds: 50_000 });
    const recs = checkStatThresholds(character, "GA");
    const convertRec = recs.find((r) => r.id.includes("convert-cash"));
    expect(convertRec).toBeDefined();
    expect(convertRec?.priority).toBe("medium");
    expect(convertRec?.action.type).toBe("convertCash");
  });

  it("does not suggest converting savings-only wealth", () => {
    const character = createCharacter({ cashOnHand: 0, savingsOnHand: 500_000, funds: 50_000 });
    const recs = checkStatThresholds(character, "GA");
    const convertRec = recs.find((r) => r.id.includes("convert-cash"));
    expect(convertRec).toBeUndefined();
  });

  it("quotes the shared conversion and capped infamy legs", () => {
    const character = createCharacter({ cashOnHand: 500_000, funds: 50_000 });
    const recs = checkStatThresholds(character, "GA");
    const convertRec = recs.find((r) => r.id.includes("convert-cash"));
    expect(convertRec?.why).toContain("+$250,000");
    expect(convertRec?.why).toContain("+10 infamy");
    expect(convertRec?.action.estimatedBenefit).toBe("+$250,000 campaign funds");
  });

  it("caps whale infamy at 100 like the execution does", () => {
    // The old inline formula omitted the cap and printed +136 here.
    const character = createCharacter({ cashOnHand: 50_000_000, funds: 50_000 });
    const recs = checkStatThresholds(character, "GA");
    const convertRec = recs.find((r) => r.id.includes("convert-cash"));
    expect(convertRec?.why).toContain("+100 infamy");
    expect(convertRec?.why).not.toContain("+136 infamy");
    expect(convertRec?.action.estimatedBenefit).toBe("+$25,000,000 campaign funds");
  });
});

describe("compareMarketPosition", () => {
  it("returns no recommendations when market position is healthy", () => {
    const character = createCharacter();
    const positions: CorpMarketPosition[] = [
      {
        corporationId: "corp1",
        corporationName: "Test Corp",
        revenue: 100_000_000,
        marketSharePercent: 25,
        sectorType: "technology",
        stateId: "GA",
        avgMarketShare: 20,
      },
    ];
    const recs = compareMarketPosition(positions, character);
    expect(recs.length).toBe(0);
  });

  it("flags underperforming market share (<50% of avg)", () => {
    const character = createCharacter();
    const positions: CorpMarketPosition[] = [
      {
        corporationId: "corp1",
        corporationName: "Test Corp",
        revenue: 10_000_000,
        marketSharePercent: 5,
        sectorType: "technology",
        stateId: "GA",
        avgMarketShare: 20,
      },
    ];
    const recs = compareMarketPosition(positions, character);
    expect(recs.length).toBe(1);
    expect(recs[0].priority).toBe("medium");
    expect(recs[0].category).toBe("competitive");
    expect(recs[0].action.type).toBe("split");
  });

  it("skips recommendation when user is only corp in sector (avgMarketShare = 100%)", () => {
    const character = createCharacter();
    const positions: CorpMarketPosition[] = [
      {
        corporationId: "corp1",
        corporationName: "Test Corp",
        revenue: 100_000_000,
        marketSharePercent: 100,
        sectorType: "defense",
        stateId: "GA",
        avgMarketShare: 100,
      },
    ];
    const recs = compareMarketPosition(positions, character);
    expect(recs.length).toBe(0);
  });
});

describe("checkPartyActions", () => {
  it("returns no recommendations without party data", () => {
    const character = createCharacter();
    const recs = checkPartyActions(null, null, null, character);
    expect(recs.length).toBe(0);
  });

  it("suggests GOTV when national party treasury is healthy", () => {
    const character = createCharacter({ party: "1" });
    const party: PoliticalParty = {
      _id: new ObjectId(),
      sequentialId: 1,
      countryId: "US",
      name: "Democrats",
      abbreviation: "DEM",
      color: "#0000FF",
      economicPosition: -40,
      socialPosition: -30,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      committeeIds: [],
      memberCount: 10,
      isDefault: true,
      createdBy: null,
      treasury: 500_000,
      nationalTaxRate: 10,
      politicalStrength: 100,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const partyBudget: PartyBudget = {
      _id: new ObjectId(),
      partyId: "1",
      scope: "national" as const,
      countryId: "US",
      gotvBudgetPerTurn: 0,
      gotvBudgetPercent: 0,
      orgBuildingPercent: 0,
      suppressionBudgetPercent: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const recs = checkPartyActions(party, partyBudget, null, character);
    const gotvRec = recs.find((r) => r.action.type === "gotv");
    expect(gotvRec).toBeDefined();
    expect(gotvRec?.priority).toBe("medium");
    expect(gotvRec?.link).toBe("/country/us/parties/1?tab=treasury");
  });

  it("does not suggest GOTV when partyBudget alone is provided (no treasury source)", () => {
    const character = createCharacter({ party: "1" });
    const partyBudget: PartyBudget = {
      _id: new ObjectId(),
      partyId: "1",
      scope: "national" as const,
      countryId: "US",
      gotvBudgetPerTurn: 0,
      gotvBudgetPercent: 0,
      orgBuildingPercent: 0,
      suppressionBudgetPercent: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const recs = checkPartyActions(null, partyBudget, null, character);
    expect(recs.find((r) => r.action.type === "gotv")).toBeUndefined();
  });

  it("suggests Build Org when PS is available", () => {
    const character = createCharacter({ party: "democrats" });
    const statePartyOrg: StatePartyOrg = {
      _id: "GA_democrats",
      countryId: "US",
      stateId: "GA",
      partyId: "democrats",
      organization: 30,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      treasury: 50_000,
      stateTaxRate: 0,
      politicalStrength: 10, // has PS to spend
      createdAt: new Date(),
      updatedAt: new Date(),
      hasPresence: true,
    };
    const partyBudget: PartyBudget = {
      _id: new ObjectId(),
      partyId: "democrats",
      scope: "state" as const,
      countryId: "US",
      stateId: "GA",
      gotvBudgetPerTurn: 0,
      gotvBudgetPercent: 0,
      orgBuildingPercent: 0,
      suppressionBudgetPercent: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const recs = checkPartyActions(null, partyBudget, statePartyOrg, character);
    const orgRec = recs.find((r) => r.action.type === "build-org");
    expect(orgRec).toBeDefined();
    expect(orgRec?.priority).toBe("high");
  });

  // Build Org charges the treasury as well as PS from 2026-09-02. A card that
  // states `funds: 0` tells the player the action is free.
  it("quotes the cash cost of Build Org rather than claiming it is free", () => {
    const character = createCharacter({ party: "democrats" });
    const statePartyOrg: StatePartyOrg = {
      _id: "GA_democrats",
      countryId: "US",
      stateId: "GA",
      partyId: "democrats",
      organization: 30,
      politicalStrength: 12,
      treasury: 5_000_000,
      stateTaxRate: 0,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      hasPresence: true,
    };

    const recs = checkPartyActions(null, null, statePartyOrg, character);
    const orgRec = recs.find((r) => r.action.type === "build-org");

    expect(orgRec?.action.estimatedCost.funds).toBe(
      orgBuildCashPrice("US", "state", BUILD_ORG_BASE_PS_COST)
    );
    expect(orgRec?.why).toMatch(/money|funds|treasury/i);
  });

  it("does not suggest Build Org when PS is zero (nothing to spend)", () => {
    const character = createCharacter({ party: "democrats" });
    const statePartyOrg: StatePartyOrg = {
      _id: "GA_democrats",
      countryId: "US",
      stateId: "GA",
      partyId: "democrats",
      organization: 30,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      treasury: 50_000,
      stateTaxRate: 0,
      politicalStrength: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      hasPresence: true,
    };
    const partyBudget: PartyBudget = {
      _id: new ObjectId(),
      partyId: "democrats",
      scope: "state" as const,
      countryId: "US",
      stateId: "GA",
      gotvBudgetPerTurn: 0,
      gotvBudgetPercent: 0,
      orgBuildingPercent: 0,
      suppressionBudgetPercent: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const recs = checkPartyActions(null, partyBudget, statePartyOrg, character);
    expect(recs.find((r) => r.action.type === "build-org")).toBeUndefined();
  });
});

describe("generateRecommendations", () => {
  it("returns sorted recommendations by priority", () => {
    const character = createCharacter({
      actions: 150, // hoarding (high)
      funds: 10_000, // critical
      donorBaseLevel: 1,
    });
    const recs = generateRecommendations({ character, currentTurn: 1 });
    expect(recs.length).toBeGreaterThan(1);
    // First should be critical
    expect(recs[0].priority).toBe("critical");
  });

  it("limits to top 10 recommendations", () => {
    const character = createCharacter({
      actions: 150,
      funds: 10_000,
      donorBaseLevel: 1,
      favorability: 30,
      politicalInfluence: 5,
      cashOnHand: 500_000,
    });
    const recs = generateRecommendations({ character, currentTurn: 1 });
    expect(recs.length).toBeLessThanOrEqual(10);
  });

  it("never recommends splitting an unowned market", () => {
    const character = createCharacter({ homeState: "GA" });
    const recs = generateRecommendations({
      character,
      currentTurn: 1,
      userCorpSectorTypes: ["retail"],
    });
    expect(recs.some((r) => r.id.includes("unowned"))).toBe(false);
    expect(recs.some((r) => r.action.type === "split")).toBe(false);
  });

  it("includes competitive market position recommendations", () => {
    const character = createCharacter();
    const marketPositions: CorpMarketPosition[] = [
      {
        corporationId: "corp1",
        corporationName: "Test Corp",
        revenue: 10_000_000,
        marketSharePercent: 5,
        sectorType: "technology",
        stateId: "GA",
        avgMarketShare: 25,
      },
    ];
    const recs = generateRecommendations({
      character,
      marketPositions,
      currentTurn: 1,
    });
    const msRec = recs.find((r) => r.id.includes("low-ms"));
    expect(msRec).toBeDefined();
  });
});

describe("checkGettingStarted", () => {
  it("nags a plan-less character, which is what every pre-plan character is", () => {
    const items = checkGettingStarted(createCharacter(), false, false);
    expect(items.map((r) => r.category)).toEqual([
      "getting-started",
      "getting-started",
      "getting-started",
    ]);
  });

  it("stays quiet for a player who never asked to be shown politics", () => {
    const investor = createCharacter({
      tutorial: {
        experience: "new",
        interests: ["invest"],
        chosenAt: new Date("2026-07-27"),
      },
    });
    expect(checkGettingStarted(investor, false, false)).toEqual([]);
  });

  it("still nags a player who asked for the top job", () => {
    const statesman = createCharacter({
      tutorial: {
        experience: "new",
        interests: ["nation"],
        chosenAt: new Date("2026-07-27"),
      },
    });
    expect(checkGettingStarted(statesman, false, false).length).toBeGreaterThan(0);
  });

  it("honors the legacy politics track", () => {
    const legacy = createCharacter({ tutorialTrack: "politics" });
    expect(checkGettingStarted(legacy, false, false).length).toBeGreaterThan(0);
  });
});

describe("corporation founding recommendation", () => {
  it("links to the market creation controls rather than a corporation ID", () => {
    const recs = generateRecommendations({ character: createCharacter(), currentTurn: 1 });
    expect(recs.find((rec) => rec.action.type === "foundCorporation")?.link).toBe("/market");
  });
});
