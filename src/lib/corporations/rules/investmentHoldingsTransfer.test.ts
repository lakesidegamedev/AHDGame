import { describe, expect, it } from "vitest";
import {
  planSelfHeldShareRelease,
  stripSelfHeldFromStockSwapToHolders,
  weightedAverageCost,
  wouldHoldingsTransferCreateControlCycle,
} from "./investmentHoldingsTransfer";

describe("investmentHoldingsTransfer rules", () => {
  it("computes finite weighted averages and falls back cleanly on missing values", () => {
    expect(weightedAverageCost(10, 100, 20, 100)).toBe(15);
    expect(weightedAverageCost(100, 60, 120, 40)).toBe(108);
    expect(weightedAverageCost(undefined, 10, 20, 10)).toBeUndefined();
    expect(weightedAverageCost(10, 10, undefined, 10)).toBe(10);
  });

  it("retires self-held shares on private survivors and floats them on public survivors", () => {
    expect(
      planSelfHeldShareRelease({ isPrivate: false, totalShares: 1000, incomingShares: 25 })
    ).toEqual({ mode: "float", shares: 25 });
    expect(
      planSelfHeldShareRelease({ isPrivate: true, totalShares: 1000, incomingShares: 25 })
    ).toEqual({ mode: "retire", shares: 25 });
    expect(
      planSelfHeldShareRelease({ isPrivate: true, totalShares: 25, incomingShares: 25 })
    ).toEqual({ mode: "float", shares: 25 });
  });

  it("strips fromCorp self-held shares into toPublicFloat before stock-for-stock rollover", () => {
    const res = stripSelfHeldFromStockSwapToHolders({
      fromKey: "corp:from",
      toHolders: [
        { key: "corp:parent", shares: 600 },
        { key: "corp:from", shares: 150, superShares: 50 },
        { key: "char:alice", shares: 250 },
      ],
      toPublicFloat: 100,
    });
    expect(res.releasedShares).toBe(150);
    expect(res.toPublicFloat).toBe(250);
    expect(res.toHolders).toEqual([
      { key: "corp:parent", shares: 600 },
      { key: "char:alice", shares: 250 },
    ]);
  });

  it("allows non-controlling cross-holdings and blocks circular control loops", () => {
    // Parent controls SubA (60%) and SubB (60%). SubA holds 20% of Parent, SubB holds 15% of Parent -> 35% <= 50%, safe.
    expect(
      wouldHoldingsTransferCreateControlCycle({
        fromCorpId: "subA",
        toCorpId: "subB",
        corporations: [
          {
            id: "parent",
            totalShares: 1000,
            shareholders: [
              { corporationId: "subA", shares: 200 },
              { corporationId: "subB", shares: 150 },
            ],
          },
          {
            id: "subA",
            totalShares: 1000,
            shareholders: [{ corporationId: "parent", shares: 600 }],
          },
          {
            id: "subB",
            totalShares: 1000,
            shareholders: [{ corporationId: "parent", shares: 600 }],
          },
        ],
      })
    ).toBe(false);

    // SubA holds 30% of Parent and SubB holds 25% of Parent -> combined 55% > 50%, forming parent -> subB -> parent cycle.
    expect(
      wouldHoldingsTransferCreateControlCycle({
        fromCorpId: "subA",
        toCorpId: "subB",
        corporations: [
          {
            id: "parent",
            totalShares: 1000,
            shareholders: [
              { corporationId: "subA", shares: 300 },
              { corporationId: "subB", shares: 250 },
            ],
          },
          {
            id: "subA",
            totalShares: 1000,
            shareholders: [{ corporationId: "parent", shares: 600 }],
          },
          {
            id: "subB",
            totalShares: 1000,
            shareholders: [{ corporationId: "parent", shares: 600 }],
          },
        ],
      })
    ).toBe(true);

    // Dual-class supershares on Parent keep founder above 50% voting power, so 55% economic stake is not a control cycle.
    expect(
      wouldHoldingsTransferCreateControlCycle({
        fromCorpId: "subA",
        toCorpId: "subB",
        corporations: [
          {
            id: "parent",
            totalShares: 1000,
            superShareMultiplier: 10,
            shareholders: [
              { shares: 200, superShares: 200 },
              { corporationId: "subA", shares: 300 },
              { corporationId: "subB", shares: 250 },
            ],
          },
          {
            id: "subA",
            totalShares: 1000,
            shareholders: [{ corporationId: "parent", shares: 600 }],
          },
          {
            id: "subB",
            totalShares: 1000,
            shareholders: [{ corporationId: "parent", shares: 600 }],
          },
        ],
      })
    ).toBe(false);
  });
});
