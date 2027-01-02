import { describe, expect, it } from "vitest";
import { betweenMarkets, incomeTrend, nextOpening } from "./moneyRules";

const till = (cash: number, id = "home") => [{ id, cash }];

describe("money between markets", () => {
  it("averages what arrived over the turns that were played", () => {
    const between = betweenMarkets([
      { opening: till(100), closing: till(40) },
      { opening: till(110), closing: till(50) },
      { opening: till(140), closing: till(60) },
    ]);
    expect(between.get("home")).toBe(80);
  });

  it("knows nothing from one turn, and then holds cash steady", () => {
    const between = betweenMarkets([{ opening: till(100), closing: till(40) }]);
    expect(between.size).toBe(0);
    expect(nextOpening(till(100), till(40), between)).toEqual(till(100));
  });

  it("adds the usual arrivals to what the market left, never below nothing", () => {
    expect(nextOpening(till(100), till(40), new Map([["home", 80]]))).toEqual(till(120));
    expect(nextOpening(till(100), till(40), new Map([["home", -80]]))).toEqual(till(0));
  });

  it("leaves out an account that was not there the turn before", () => {
    const between = betweenMarkets([
      { opening: till(1), closing: till(1) },
      { opening: till(9, "new"), closing: till(9, "new") },
    ]);
    expect(between.size).toBe(0);
  });

  it("follows income that climbs, and lets the climb fade", () => {
    // 60, then 80, then 100 arrives.
    const played = [
      { opening: till(0), closing: till(40) },
      { opening: till(100), closing: till(40) },
      { opening: till(120), closing: till(40) },
      { opening: till(140), closing: till(40) },
    ];
    const grown = incomeTrend(played);
    expect(80 * grown(0)).toBeCloseTo(100);
    expect(80 * grown(1)).toBeCloseTo(119);
    expect(grown(500)).toBeLessThan(7);
    expect(incomeTrend(played.slice(0, 2))(5)).toBe(1);
  });
});
