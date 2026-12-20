import { describe, it, expect } from "vitest";
import type { CommodityType } from "@/lib/constants/commodities";
import {
  advanceCapitalStock,
  capitalUtilizationFactor,
  CAPITAL_DEPRECIATION_PER_TURN,
  CAPITAL_SEED_HEADROOM,
  impliedOutputUnits,
  seedCapitalStock,
} from "./capital";

const base = { iron: 120, coal: 150 } as Record<CommodityType, number>;

describe("impliedOutputUnits", () => {
  it("is Σ revenue×rate/base over the output mix", () => {
    expect(impliedOutputUnits(24_000, { iron: 0.5 }, base, 1)).toBe(100);
    expect(impliedOutputUnits(24_000, { iron: 0.5, coal: 0.25 }, base, 1)).toBe(140);
  });
  it("guards zero/negative revenue and zero base prices", () => {
    expect(impliedOutputUnits(0, { iron: 0.5 }, base, 1)).toBe(0);
    expect(impliedOutputUnits(-5, { iron: 0.5 }, base, 1)).toBe(0);
    expect(
      impliedOutputUnits(24_000, { iron: 0.5 }, { iron: 0 } as Record<CommodityType, number>, 1)
    ).toBe(0);
  });
});

describe("seedCapitalStock", () => {
  it("seeds with 10% headroom over implied output", () => {
    expect(seedCapitalStock(24_000, { iron: 0.5 }, base, 1)).toBeCloseTo(
      100 * CAPITAL_SEED_HEADROOM,
      10
    );
  });
});

describe("advanceCapitalStock", () => {
  it("grows with investment", () => {
    expect(advanceCapitalStock({ prevStock: 100, currentGrowthRate: 1 })).toBeCloseTo(
      100 * (1.01 - CAPITAL_DEPRECIATION_PER_TURN),
      10
    );
  });
  it("decays by exactly the depreciation rate with zero investment", () => {
    expect(advanceCapitalStock({ prevStock: 100, currentGrowthRate: 0 })).toBeCloseTo(
      100 * (1 - CAPITAL_DEPRECIATION_PER_TURN),
      10
    );
  });
  it("floors at zero and treats garbage stock as zero", () => {
    expect(advanceCapitalStock({ prevStock: NaN, currentGrowthRate: 5 })).toBe(0);
    expect(advanceCapitalStock({ prevStock: -10, currentGrowthRate: 0 })).toBe(0);
  });
});

describe("capitalUtilizationFactor", () => {
  it("caps at 1 with spare capacity and scales below", () => {
    expect(capitalUtilizationFactor(200, 100)).toBe(1);
    expect(capitalUtilizationFactor(50, 100)).toBe(0.5);
  });
  it("is 1 with nothing to produce, 0 with expected output and no capital", () => {
    expect(capitalUtilizationFactor(0, 0)).toBe(1);
    expect(capitalUtilizationFactor(0, 100)).toBe(0);
    expect(capitalUtilizationFactor(NaN, 100)).toBe(0);
  });
});

import { advanceCapitalBookAnchor } from "./capital";

describe("advanceCapitalBookAnchor", () => {
  it("seeds at current NPV on first exposure (flip = no-op)", () => {
    expect(advanceCapitalBookAnchor({ prevAnchor: null, sectorNPV: 1000 })).toBe(1000);
    expect(advanceCapitalBookAnchor({ prevAnchor: 0, sectorNPV: 1000 })).toBe(1000);
  });
  it("ratchets up when NPV rises above the anchor", () => {
    expect(advanceCapitalBookAnchor({ prevAnchor: 1000, sectorNPV: 1500 })).toBe(1500);
  });
  it("eases toward current NPV when it falls below the anchor", () => {
    // Gap 600 closes 4% in one turn: 400 + 600 * 0.96 = 976.
    expect(advanceCapitalBookAnchor({ prevAnchor: 1000, sectorNPV: 400 })).toBeCloseTo(976, 6);
  });
  it("fades a stale peak to near current NPV within a year (48 turns)", () => {
    let a = 1000;
    for (let i = 0; i < 48; i++) a = advanceCapitalBookAnchor({ prevAnchor: a, sectorNPV: 400 });
    expect(a).toBeCloseTo(400 + 600 * Math.pow(0.96, 48), 4);
    expect(a).toBeLessThan(400 + 600 * 0.15);
    expect(a).toBeGreaterThan(400);
  });
  it("moves the anchor at most the convergence share of the gap per turn", () => {
    const next = advanceCapitalBookAnchor({ prevAnchor: 1000, sectorNPV: 800 });
    expect(next).toBeGreaterThanOrEqual(1000 - 0.04 * 200 - 1e-9);
  });
  it("never falls below current NPV", () => {
    let a = 1000;
    for (let i = 0; i < 500; i++) a = advanceCapitalBookAnchor({ prevAnchor: a, sectorNPV: 900 });
    expect(a).toBeGreaterThanOrEqual(900);
  });
  it("re-ratchets instantly after a recovery", () => {
    let a = 1000;
    for (let i = 0; i < 20; i++) a = advanceCapitalBookAnchor({ prevAnchor: a, sectorNPV: 400 });
    expect(advanceCapitalBookAnchor({ prevAnchor: a, sectorNPV: 2000 })).toBe(2000);
  });
  it("caps the anchor at a multiple of current NPV (kills the ghost high-water mark)", () => {
    // prev 1000 vs NPV 100 is a 10x impairment: the slow decay would hold it near
    // 999.5 for ever, but the cap snaps it to 5 x NPV = 500.
    expect(advanceCapitalBookAnchor({ prevAnchor: 1000, sectorNPV: 100 })).toBe(500);
  });
  it("snaps a zero-earnings sector to no going-concern book", () => {
    // NPV 0 → cap 0. A plant earning nothing has no going-concern value, so it
    // must not carry a book, however high its early-life peak was.
    let a = 1_000_000;
    for (let i = 0; i < 3; i++) a = advanceCapitalBookAnchor({ prevAnchor: a, sectorNPV: 0 });
    expect(a).toBe(0);
  });
  it("honors a custom depreciation rate within the cap", () => {
    // NPV 500 keeps the 5x cap (2500) non-binding; convergence off so the custom
    // 0.1 decay shows.
    expect(
      advanceCapitalBookAnchor({
        prevAnchor: 1000,
        sectorNPV: 500,
        depreciationPerTurn: 0.1,
        convergencePerTurn: 0,
      })
    ).toBeCloseTo(900, 6);
  });
});

import {
  softenedMarketRealization,
  softenedMarketRealizationAmount,
  governorEffectiveCap,
  MARKET_REALIZATION_DEVIATION_CAP,
  MARKET_REALIZATION_RAMP_TURNS,
} from "./capital";

describe("governorEffectiveCap (C8: the cap widens with the ramp)", () => {
  const cap = 0.15;

  it("is the configured cap at lambda 0 and releases entirely at full ramp", () => {
    expect(governorEffectiveCap(cap, 0)).toBeCloseTo(cap, 12);
    expect(governorEffectiveCap(cap, 1)).toBe(Number.POSITIVE_INFINITY);
    expect(governorEffectiveCap(cap, 1.5)).toBe(Number.POSITIVE_INFINITY);
  });

  it("bounds the BLENDED deviation at exactly the configured cap at half ramp", () => {
    // The designed calibration point: lambda * capEffective(lambda) === cap at
    // lambda = 0.5, so a mid-ramp world is governed exactly as tightly as the
    // old constant-cap world was.
    expect(0.5 * governorEffectiveCap(cap, 0.5)).toBeCloseTo(cap, 12);
  });

  it("is TIGHTER than the old constant cap for the first half of the ramp", () => {
    for (const lambda of [0.1, 0.25, 0.4]) {
      expect(lambda * governorEffectiveCap(cap, lambda)).toBeLessThan(cap);
    }
  });

  it("widens monotonically", () => {
    let prev = -Infinity;
    for (const lambda of [0, 0.2, 0.5, 0.8, 0.95]) {
      const c = governorEffectiveCap(cap, lambda);
      expect(c).toBeGreaterThan(prev);
      prev = c;
    }
  });
});

describe("softenedMarketRealization (retired launch-safety governor)", () => {
  it("passes live market factor straight through by default", () => {
    expect(softenedMarketRealization(0.8, 0.6, 100, 100)).toBe(0.6);
    expect(softenedMarketRealization(1.2, 2.0, 5, 5)).toBe(2.0);
    expect(softenedMarketRealization(0.9, 0.5, null, null)).toBe(0.5);
    expect(softenedMarketRealization(1, 5, 0, MARKET_REALIZATION_RAMP_TURNS)).toBeCloseTo(5, 6);
    expect(softenedMarketRealization(1, 0.01, 0, MARKET_REALIZATION_RAMP_TURNS)).toBeCloseTo(
      0.01,
      6
    );
  });

  it("returns the ledger baseline for degenerate FACTORS", () => {
    const rt = MARKET_REALIZATION_RAMP_TURNS;
    expect(softenedMarketRealization(1, 0, 0, rt)).toBe(1);
    expect(softenedMarketRealization(1, -3, 0, rt)).toBe(1);
    expect(softenedMarketRealization(0, 0.5, 0, rt)).toBeCloseTo(0.5, 6);
    expect(softenedMarketRealization(Number.NaN, 2, 0, rt)).toBeCloseTo(2, 6);
  });

  it("still honors explicit custom cap and ramp arguments", () => {
    expect(softenedMarketRealization(1, 99, 0, 5, 0.5, 10)).toBeCloseTo(1.5, 6);
    expect(softenedMarketRealization(1, 1.05, 0, 5, 0.15, 10)).toBeCloseTo(1 + 0.5 * 0.05, 6);
  });
});

describe("softenedMarketRealizationAmount (C5: zero means zero)", () => {
  const rt = MARKET_REALIZATION_RAMP_TURNS;

  it("pays a fully halted plant exactly nothing and passes live revenue straight through", () => {
    expect(softenedMarketRealizationAmount(1_000, 0, 0, rt)).toBe(0);
    expect(softenedMarketRealizationAmount(1_000, 0, 100, 100)).toBe(0);
    expect(softenedMarketRealizationAmount(1_000, 9_999, 100, 100)).toBe(9_999);
  });

  it("is continuous across zero production", () => {
    const epsilon = softenedMarketRealizationAmount(1_000, 1e-9, 0, 5, 0.15, 10);
    const zero = softenedMarketRealizationAmount(1_000, 0, 0, 5, 0.15, 10);
    expect(Math.abs(epsilon - zero)).toBeLessThan(1e-6);
    expect(zero).toBeLessThan(1_000);
  });

  it("never returns a negative amount", () => {
    expect(softenedMarketRealizationAmount(1_000, -50, 0, rt)).toBe(0);
  });

  it("passes the market amount through when there is no baseline to govern", () => {
    expect(softenedMarketRealizationAmount(0, 700, 0, rt)).toBe(700);
    expect(softenedMarketRealizationAmount(Number.NaN, 700, 0, rt)).toBe(700);
    expect(softenedMarketRealizationAmount(0, 0, 0, rt)).toBe(0);
  });
});

import { governorAnchorTurn } from "./capital";

describe("governorAnchorTurn: new sectors join the world's ramp", () => {
  it("anchors a sector founded after the world flip at the flip turn", () => {
    expect(governorAnchorTurn(129, 0)).toBe(0);
    expect(governorAnchorTurn(129, 40)).toBe(40);
  });
  it("keeps a sector's own stamp when it predates the world anchor", () => {
    expect(governorAnchorTurn(10, 40)).toBe(10);
  });
  it("passes through when either side is missing", () => {
    expect(governorAnchorTurn(null, 0)).toBeNull();
    expect(governorAnchorTurn(undefined, 0)).toBeUndefined();
    expect(governorAnchorTurn(129, null)).toBe(129);
  });
  it("lets a post-flip sector realise the world's ramp share, not a fresh clamp", () => {
    // World on plants since turn 0, now turn 130 of a 240-turn ramp. A sector
    // born on turn 129 must be clamped like every other sector, not at λ≈0.
    const own = softenedMarketRealizationAmount(1_000, 3_000, 129, 130, 1, 240);
    const joined = softenedMarketRealizationAmount(
      1_000,
      3_000,
      governorAnchorTurn(129, 0),
      130,
      1,
      240
    );
    const peer = softenedMarketRealizationAmount(1_000, 3_000, 0, 130, 1, 240);
    expect(joined).toBeCloseTo(peer, 9);
    expect(joined).toBeGreaterThan(own);
  });
});

import { governorGlideAnchorTurn, MARKET_GOVERNOR_GLIDE_TURNS } from "./capital";

describe("governorGlideAnchorTurn: phase the governor out on a schedule", () => {
  const RAMP = 240;
  const lambdaFor = (start: number, now: number, glideStart: number | null) => {
    const anchor = governorAnchorTurn(start, governorGlideAnchorTurn(now, glideStart, 24, RAMP));
    return Math.min(1, Math.max(0, now - (anchor ?? now)) / RAMP);
  };

  it("is inert with no glide configured", () => {
    expect(governorGlideAnchorTurn(134, null, 24, RAMP)).toBeNull();
    expect(governorGlideAnchorTurn(134, undefined, 24, RAMP)).toBeNull();
    expect(lambdaFor(129, 134, null)).toBeCloseTo(5 / RAMP, 12);
  });

  it("changes nothing on the start turn", () => {
    expect(lambdaFor(129, 140, 140)).toBeCloseTo(11 / RAMP, 12);
    expect(lambdaFor(10, 140, 140)).toBeCloseTo(130 / RAMP, 12);
  });

  it("raises every sector to at least the glide share, in equal steps", () => {
    for (let k = 0; k <= 24; k++) {
      const young = lambdaFor(139, 140 + k, 140);
      expect(young).toBeGreaterThanOrEqual(k / 24 - 1e-12);
      if (k > 0) expect(young - lambdaFor(139, 139 + k, 140)).toBeLessThanOrEqual(1 / 24 + 1e-9);
    }
  });

  it("keeps a sector already further along on its own ramp", () => {
    expect(lambdaFor(0, 146, 140)).toBeCloseTo(146 / RAMP, 12);
  });

  it("releases the governor for every sector once the glide ends", () => {
    expect(lambdaFor(163, 164, 140)).toBe(1);
    expect(lambdaFor(0, 200, 140)).toBe(1);
    expect(softenedMarketRealizationAmount(1_000, 3_000, 160, 164, 0.15, RAMP)).toBeLessThan(3_000);
    const anchor = governorAnchorTurn(160, governorGlideAnchorTurn(164, 140, 24, RAMP));
    expect(softenedMarketRealizationAmount(1_000, 3_000, anchor, 164, 0.15, RAMP)).toBe(3_000);
  });

  it("defaults the glide length", () => {
    const a = governorGlideAnchorTurn(150, 140, undefined, RAMP);
    expect(a).toBeCloseTo(150 - RAMP * (10 / MARKET_GOVERNOR_GLIDE_TURNS), 12);
  });
});

import { proportionalGlideAnchorTurn, proportionalGovernorGlide } from "./capital";

describe("proportional governor glide: every sector moves every turn", () => {
  const RAMP = 240;
  const lambdaAt = (
    start: number,
    glide: NonNullable<ReturnType<typeof proportionalGovernorGlide>>
  ) => (glide.currentTurn - proportionalGlideAnchorTurn(start, glide)) / RAMP;

  it("is inert when no start turn is configured", () => {
    expect(proportionalGovernorGlide(180, null, 24, RAMP, 0.3)).toBeNull();
    expect(proportionalGovernorGlide(180, undefined, 24, RAMP, 0.3)).toBeNull();
  });

  it("changes nothing on the switch-over turn (own share or frozen floor, whichever is higher)", () => {
    const g = proportionalGovernorGlide(178, 178, 24, RAMP, 1 / 3)!;
    // Seeded sector at turn 1: own share 177/240 = 0.7375, above the floor.
    expect(lambdaAt(1, g)).toBeCloseTo(177 / 240, 9);
    // Play-founded sector at turn 150: own 28/240, lifted by the frozen floor.
    expect(lambdaAt(150, g)).toBeCloseTo(1 / 3, 9);
  });

  it("closes the same fraction of every sector's remaining gap each turn", () => {
    const g = proportionalGovernorGlide(184, 178, 24, RAMP, 0)!; // progress 0.25
    const seeded = lambdaAt(1, g); // own 183/240
    const young = lambdaAt(170, g); // own 14/240
    expect(1 - seeded).toBeCloseTo((1 - 183 / 240) * 0.75, 9);
    expect(1 - young).toBeCloseTo((1 - 14 / 240) * 0.75, 9);
  });

  it("releases the governor for every sector at the end", () => {
    const g = proportionalGovernorGlide(202, 178, 24, RAMP, 0.25)!;
    expect(lambdaAt(1, g)).toBeCloseTo(1, 9);
    expect(lambdaAt(200, g)).toBeCloseTo(1, 9);
  });

  it("never moves a sector backwards from one turn to the next", () => {
    let prev = 0;
    for (let t = 178; t <= 202; t++) {
      const l = lambdaAt(160, proportionalGovernorGlide(t, 178, 24, RAMP, 1 / 3)!);
      expect(l).toBeGreaterThanOrEqual(prev - 1e-12);
      prev = l;
    }
  });

  it("governorAnchorTurn routes to the proportional anchor when a glide is supplied", () => {
    const g = proportionalGovernorGlide(184, 178, 24, RAMP, 0)!;
    expect(governorAnchorTurn(1, null, g)).toBeCloseTo(proportionalGlideAnchorTurn(1, g), 9);
    expect(governorAnchorTurn(null, null, g)).toBeNull();
  });
});

import { buildMarketContext } from "./marketContext";

describe("buildMarketContext glide mode", () => {
  it("keeps the floor glide unless the mode says proportional", () => {
    const floor = buildMarketContext("plants", {
      currentTurn: 184,
      glideStartTurn: 170,
      glideTurns: 24,
    });
    expect(floor.governorGlide).toBeNull();
    expect(floor.worldGovernorAnchorTurn).not.toBeNull();
  });

  it("switches to per-sector proportional anchors and drops the world anchor", () => {
    const ctx = buildMarketContext("plants", {
      currentTurn: 184,
      glideStartTurn: 178,
      glideTurns: 24,
      glideMode: "proportional",
      glideFloor: 1 / 3,
    });
    expect(ctx.worldGovernorAnchorTurn).toBeNull();
    expect(ctx.governorGlide).toMatchObject({ currentTurn: 184, progress: 0.25, floor: 1 / 3 });
    expect(ctx.governorGlideEndTurn).toBe(202);
  });
});
