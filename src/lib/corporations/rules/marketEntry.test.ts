import { describe, expect, it } from "vitest";
import {
  CAPACITY_BUILD_TURNS,
  computeBuildCost,
  techBuildTurns,
} from "@/lib/constants/capacityEconomy";
import { foundingStarterUnits, sectorEntryFeeAnchor } from "@/lib/corporations/foundingPlant";
import {
  evaluateMarketEntry,
  marketEntryMessage,
  quoteFoundingEntry,
  type MarketEntryFacts,
} from "./marketEntry";

const OPEN_FACTS: MarketEntryFacts = {
  actionsPausedMessage: null,
  nppControlled: false,
  commandEconomy: false,
  alreadyOperating: false,
  retailPauseTurnsRemaining: null,
  liquidCapitalAnchor: 10_000,
  entryCostAnchor: 5_000,
};

describe("evaluateMarketEntry", () => {
  it("opens a market when no rule refuses it", () => {
    expect(evaluateMarketEntry(OPEN_FACTS)).toEqual({
      canEnter: true,
      reason: null,
      message: null,
    });
  });

  it("refuses while corporation actions are paused, with the pause message", () => {
    const verdict = evaluateMarketEntry({
      ...OPEN_FACTS,
      actionsPausedMessage: "Corporation actions are currently paused by an admin",
    });
    expect(verdict).toEqual({
      canEnter: false,
      reason: "actions_paused",
      message: "Corporation actions are currently paused by an admin",
    });
  });

  it("refuses while the corporation is under non-player management", () => {
    const verdict = evaluateMarketEntry({ ...OPEN_FACTS, nppControlled: true });
    expect(verdict.reason).toBe("player_control_required");
    expect(verdict.message).toBe(
      "Resume player control of this corporation in its settings, then try again."
    );
  });

  it("refuses a background country host", () => {
    const verdict = evaluateMarketEntry({ ...OPEN_FACTS, isBackgroundCountry: true });
    expect(verdict).toEqual({
      canEnter: false,
      reason: "background_country",
      message:
        "This country runs as a background economy; private sector construction is unavailable here.",
    });
  });

  it("refuses a command-economy host", () => {
    const verdict = evaluateMarketEntry({ ...OPEN_FACTS, commandEconomy: true });
    expect(verdict.reason).toBe("command_economy");
    expect(verdict.message).toContain("command economy");
  });

  it("refuses a market the corporation already operates in", () => {
    const verdict = evaluateMarketEntry({ ...OPEN_FACTS, alreadyOperating: true });
    expect(verdict.reason).toBe("already_operating");
    expect(verdict.message).toBe(
      "You already operate in this state. Open that sector and order more capacity there."
    );
  });

  it("refuses new Retail during the demand unwind and says how long is left", () => {
    const verdict = evaluateMarketEntry({ ...OPEN_FACTS, retailPauseTurnsRemaining: 40 });
    expect(verdict.reason).toBe("retail_paused");
    expect(verdict.message).toContain("40 turns remaining");
  });

  it("refuses when cash is short of the all-in founding charge", () => {
    const verdict = evaluateMarketEntry({ ...OPEN_FACTS, liquidCapitalAnchor: 4_999 });
    expect(verdict.reason).toBe("insufficient_capital");
    expect(verdict.message).toBe(marketEntryMessage("insufficient_capital"));
  });

  it("accepts cash exactly equal to the charge", () => {
    expect(evaluateMarketEntry({ ...OPEN_FACTS, liquidCapitalAnchor: 5_000 }).canEnter).toBe(true);
  });

  it("skips the capital check until the build is priced", () => {
    expect(
      evaluateMarketEntry({ ...OPEN_FACTS, liquidCapitalAnchor: 0, entryCostAnchor: null }).canEnter
    ).toBe(true);
  });

  it("does not gate on room to build: no demand fact exists", () => {
    // A first plant into a market with no unmet demand is allowed; it
    // competes for existing sales. The verdict has no input for it.
    expect(Object.keys(OPEN_FACTS)).not.toContain("roomToBuildUnits");
  });

  it("names the first refusal in the command's order", () => {
    const verdict = evaluateMarketEntry({
      ...OPEN_FACTS,
      nppControlled: true,
      commandEconomy: true,
      alreadyOperating: true,
      retailPauseTurnsRemaining: 3,
      liquidCapitalAnchor: 0,
    });
    expect(verdict.reason).toBe("player_control_required");
    expect(
      evaluateMarketEntry({
        ...OPEN_FACTS,
        alreadyOperating: true,
        retailPauseTurnsRemaining: 3,
        liquidCapitalAnchor: 0,
      }).reason
    ).toBe("already_operating");
  });
});

describe("quoteFoundingEntry", () => {
  it("prices and sizes the chosen plant while leaving omitted strategy on the default", () => {
    const inputs = {
      sectorType: "manufacturing" as const,
      preset: "2027-default",
      currentYear: 2027,
      eraUnitScale: 1,
      techExpansionDiscount: 0,
      techGrowthCostMultiplier: 1,
      techDominanceShield: 0,
      nationalMarketSharePercent: 0,
      primeRate: 5,
      acumen: 50,
      hostCostOfLivingIndex: 100,
    };
    const chosen = quoteFoundingEntry({ ...inputs, strategyId: "vehicle_assembly" });
    const defaultQuote = quoteFoundingEntry(inputs);
    expect(chosen.starterUnits).toBe(13);
    expect(defaultQuote.starterUnits).toBe(foundingStarterUnits("manufacturing"));
    expect(chosen.starterBuildAnchor).toBe(
      computeBuildCost({
        sectorType: inputs.sectorType,
        units: chosen.starterUnits,
        strategyId: "vehicle_assembly",
        year: inputs.currentYear,
        preset: inputs.preset,
        eraUnitScale: inputs.eraUnitScale,
        marketSharePercent: 0,
        nationalMarketSharePercent: 0,
        primeRate: 5,
        acumen: 50,
        hostCostOfLivingIndex: 100,
        techGrowthCostMultiplier: 1,
        techDominanceShield: 0,
        founding: true,
      }).totalAnchor
    );
  });

  it("is the entry fee plus one founding-discounted facility", () => {
    const quote = quoteFoundingEntry({
      sectorType: "manufacturing",
      preset: undefined,
      currentYear: 1991,
      eraUnitScale: 1,
      techExpansionDiscount: 0.2,
      techGrowthCostMultiplier: 0.9,
      techDominanceShield: 0.1,
      nationalMarketSharePercent: 40,
      primeRate: 5,
      acumen: 60,
      hostCostOfLivingIndex: 110,
    });
    const starterUnits = foundingStarterUnits("manufacturing");
    const starterBuild = computeBuildCost({
      sectorType: "manufacturing",
      units: starterUnits,
      strategyId: null,
      year: 1991,
      preset: undefined,
      eraUnitScale: 1,
      marketSharePercent: 0,
      nationalMarketSharePercent: 40,
      primeRate: 5,
      acumen: 60,
      hostCostOfLivingIndex: 110,
      techGrowthCostMultiplier: 0.9,
      techDominanceShield: 0.1,
      founding: true,
    }).totalAnchor;
    expect(quote.starterUnits).toBe(starterUnits);
    expect(quote.entryFeeAnchor).toBe(sectorEntryFeeAnchor(undefined, 0.2));
    expect(quote.starterBuildAnchor).toBe(starterBuild);
    expect(quote.baseCostAnchor).toBe(quote.entryFeeAnchor + starterBuild);
    expect(quote.buildTurns).toBe(techBuildTurns(CAPACITY_BUILD_TURNS("manufacturing", true), 0.9));
  });

  it("scales founding entry and starter build costs cleanly with lawCapexBuildCostMult clamped to [0.80, 1.22]", () => {
    const baseInput = {
      sectorType: "manufacturing" as const,
      preset: undefined,
      currentYear: 1991,
      eraUnitScale: 1,
      techExpansionDiscount: 0,
      techGrowthCostMultiplier: 1,
      techDominanceShield: 0,
      nationalMarketSharePercent: 10,
      primeRate: 4,
      acumen: 50,
      hostCostOfLivingIndex: 100,
    };
    const neutral = quoteFoundingEntry(baseInput);
    const proBusiness = quoteFoundingEntry({ ...baseInput, lawCapexBuildCostMult: 0.82 });
    const clampedLow = quoteFoundingEntry({ ...baseInput, lawCapexBuildCostMult: 0.5 });
    const strictPermit = quoteFoundingEntry({ ...baseInput, lawCapexBuildCostMult: 1.18 });

    expect(proBusiness.baseCostAnchor).toBeCloseTo(neutral.baseCostAnchor * 0.82, 4);
    expect(clampedLow.baseCostAnchor).toBeCloseTo(neutral.baseCostAnchor * 0.8, 4);
    expect(strictPermit.baseCostAnchor).toBeCloseTo(neutral.baseCostAnchor * 1.18, 4);
  });
});
