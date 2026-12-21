import { describe, expect, it } from "vitest";
import { boundedClosingStock } from "./coProductStockCap";

describe("boundedClosingStock", () => {
  it("caps new multi-product co-product overproduction instead of stacking unbounded stock", () => {
    const kept = boundedClosingStock({
      carriedUnits: 4_134_843,
      openingUnits: 0,
      producedUnits: 6_151_066,
      deliveredUnits: 2_007_936,
      recentSoldUnits: 2_007_936,
      coverTurns: 1,
      isMultiProduct: true,
    });
    expect(kept).toBeCloseTo(0.25 * 6_151_066, 2);
  });

  it("smoothly drains a legacy multi-product overhang over multiple turns down to the storage cap", () => {
    let opening = 57_310_000;
    const produced = 14_020_000;
    const delivered = 10_490_000;
    const cap = 0.25 * produced;
    const history: number[] = [];

    for (let turn = 0; turn < 14; turn++) {
      const carried = (opening + produced - delivered) * 0.999;
      const kept = boundedClosingStock({
        carriedUnits: carried,
        openingUnits: opening,
        producedUnits: produced,
        deliveredUnits: delivered,
        recentSoldUnits: delivered,
        coverTurns: 1,
        isMultiProduct: true,
      });
      history.push(kept);
      opening = kept;
    }

    // Turn 1 drains smoothly by 25% of legacy opening instead of cliff-dropping to cap.
    expect(history[0]).toBeCloseTo(57_310_000 * 0.75, 0);
    expect(history[0]).toBeGreaterThan(cap);
    // Monotonically converges and stays bounded at the cap even with ongoing unsold inflow.
    for (let i = 1; i < history.length; i++) {
      expect(history[i]).toBeLessThanOrEqual(history[i - 1] + 1e-6);
    }
    expect(history[history.length - 1]).toBeCloseTo(cap, 2);
  });

  it("allows single-product plants up to four cover turns before capping", () => {
    const withinCap = boundedClosingStock({
      carriedUnits: 300,
      openingUnits: 250,
      producedUnits: 100,
      deliveredUnits: 80,
      recentSoldUnits: 80,
      coverTurns: 1,
      isMultiProduct: false,
    });
    expect(withinCap).toBe(300);

    const aboveCap = boundedClosingStock({
      carriedUnits: 900,
      openingUnits: 0,
      producedUnits: 100,
      deliveredUnits: 20,
      recentSoldUnits: 20,
      coverTurns: 1,
      isMultiProduct: false,
    });
    expect(aboveCap).toBe(400);
  });

  it("leaves explicit runFullToStockpile, idle plants, and disabled stock cover untouched", () => {
    expect(
      boundedClosingStock({
        carriedUnits: 50_000,
        openingUnits: 0,
        producedUnits: 10_000,
        deliveredUnits: 1_000,
        coverTurns: 1,
        isMultiProduct: true,
        runFullToStockpile: true,
      })
    ).toBe(50_000);

    expect(
      boundedClosingStock({
        carriedUnits: 98,
        openingUnits: 100,
        producedUnits: 0,
        deliveredUnits: 0,
        recentSoldUnits: 1,
        coverTurns: 2,
        isMultiProduct: true,
      })
    ).toBe(98);

    expect(
      boundedClosingStock({
        carriedUnits: 50_000,
        openingUnits: 0,
        producedUnits: 10_000,
        deliveredUnits: 1_000,
        coverTurns: 0,
        isMultiProduct: true,
      })
    ).toBe(50_000);
  });
});
