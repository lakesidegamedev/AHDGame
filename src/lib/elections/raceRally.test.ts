import { describe, expect, it } from "vitest";
import {
  computeRaceRallyBackfireChance,
  getRaceRallyActionCost,
  quoteRaceRallyCost,
  RACE_RALLY_MAX_BACKFIRE_CHANCE,
  RACE_RALLY_MIN_BACKFIRE_CHANCE,
} from "./raceRally";

describe("raceRally pricing and backfire risk", () => {
  it("tiers AP cost by current Support", () => {
    expect(getRaceRallyActionCost(40)).toBe(6);
    expect(getRaceRallyActionCost(59)).toBe(6);
    expect(getRaceRallyActionCost(60)).toBe(8);
    expect(getRaceRallyActionCost(79)).toBe(8);
    expect(getRaceRallyActionCost(80)).toBe(10);
  });

  it("scales fund cost realistically between small states and CA/NY", () => {
    const wyoming = quoteRaceRallyCost({
      support: 50,
      statePopulation: 580_000,
      stateGdpMillions: 50_000,
      countryId: "US",
      priceLevel: 1,
    });
    const california = quoteRaceRallyCost({
      support: 50,
      statePopulation: 39_000_000,
      stateGdpMillions: 3_900_000,
      countryId: "US",
      priceLevel: 1,
    });
    expect(wyoming.fundsCostAnchor).toBeGreaterThanOrEqual(20_000);
    expect(wyoming.fundsCostAnchor).toBeLessThan(60_000);
    expect(california.fundsCostAnchor).toBeGreaterThan(140_000);
    expect(california.fundsCostAnchor).toBeGreaterThan(wyoming.fundsCostAnchor * 3);
  });

  it("deflates cost in earlier eras via priceLevel", () => {
    const modern = quoteRaceRallyCost({
      support: 50,
      statePopulation: 10_000_000,
      priceLevel: 1,
    });
    const era1953 = quoteRaceRallyCost({
      support: 50,
      statePopulation: 10_000_000,
      priceLevel: 0.1,
    });
    expect(era1953.fundsCostAnchor).toBeLessThan(modern.fundsCostAnchor * 0.2);
  });

  it("lowers backfire risk for high charisma/debate/energy and raises it for low stats", () => {
    const strong = computeRaceRallyBackfireChance({
      stats: { charisma: 9, debate: 9, energy: 9 },
      currentTurn: 100,
    });
    const neutral = computeRaceRallyBackfireChance({
      stats: { charisma: 5.5, debate: 5.5, energy: 5.5 },
      currentTurn: 100,
    });
    const weak = computeRaceRallyBackfireChance({
      stats: { charisma: 1, debate: 1, energy: 1 },
      currentTurn: 100,
    });
    expect(strong.backfireChance).toBeGreaterThanOrEqual(RACE_RALLY_MIN_BACKFIRE_CHANCE);
    expect(strong.backfireChance).toBeLessThan(neutral.backfireChance);
    expect(weak.backfireChance).toBeGreaterThan(neutral.backfireChance);
  });

  it("ramps backfire risk sharply on close-succession rallies and resets after resting 4+ turns", () => {
    const first = computeRaceRallyBackfireChance({ currentTurn: 100 });
    const second = computeRaceRallyBackfireChance({
      currentTurn: 101,
      lastRallyTurn: 100,
      rallyStreak: 1,
    });
    const third = computeRaceRallyBackfireChance({
      currentTurn: 102,
      lastRallyTurn: 101,
      rallyStreak: 2,
    });
    const rested = computeRaceRallyBackfireChance({
      currentTurn: 106,
      lastRallyTurn: 102,
      rallyStreak: 3,
    });
    expect(second.backfireChance).toBeGreaterThan(first.backfireChance + 0.1);
    expect(third.backfireChance).toBeGreaterThan(second.backfireChance + 0.1);
    expect(rested.effectiveStreak).toBe(0);
    expect(rested.backfireChance).toBeCloseTo(first.backfireChance, 5);
    expect(third.backfireChance).toBeLessThanOrEqual(RACE_RALLY_MAX_BACKFIRE_CHANCE);
  });

  it("prices 2027 RP powers (IT, IN, UKR) when live nationalGdpPerCapita is supplied", () => {
    const itAvg = quoteRaceRallyCost({
      support: 50,
      statePopulation: 58_800_000,
      stateGdpMillions: 2_390_000,
      countryId: "IT",
      preset: "2027-default",
      priceLevel: 1,
      nationalGdpPerCapita: 40_646,
    });
    const inRich = quoteRaceRallyCost({
      support: 50,
      statePopulation: 58_800_000,
      stateGdpMillions: 2_390_000 * 1.5,
      countryId: "IN",
      preset: "2027-default",
      priceLevel: 1,
      nationalGdpPerCapita: 40_646,
    });
    const ukrAvg = quoteRaceRallyCost({
      support: 50,
      statePopulation: 37_000_000,
      stateGdpMillions: 185_000,
      countryId: "UKR",
      preset: "2027-default",
      priceLevel: 1,
      nationalGdpPerCapita: 5_000,
    });
    expect(itAvg.fundsCostAnchor).toBeGreaterThan(0);
    expect(ukrAvg.fundsCostAnchor).toBeGreaterThan(0);
    expect(inRich.fundsCostAnchor).toBeGreaterThan(itAvg.fundsCostAnchor);
  });
});
