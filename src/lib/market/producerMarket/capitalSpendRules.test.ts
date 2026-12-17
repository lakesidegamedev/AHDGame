import { describe, expect, it } from "vitest";
import {
  buildWorkThisTurn,
  CAPITAL_GOODS_BASKET,
  investmentBuyerFunding,
} from "./capitalSpendRules";

describe("construction work as demand", () => {
  it("spreads a smooth order's paid cost over its window and never more than it paid", () => {
    const order = { costPaidAnchor: 100, startTurn: 10, onlineTurn: 14, smooth: true };
    const slices = [10, 11, 12, 13, 14, 15].map((t) => buildWorkThisTurn(order, t));
    expect(slices).toEqual([0, 25, 25, 25, 25, 0]);
    expect(slices.reduce((a, b) => a + b, 0)).toBeCloseTo(100);
  });

  it("spreads a legacy order's work over its window like any other order", () => {
    const order = { costPaidAnchor: 100, startTurn: 10, onlineTurn: 14, deliveryBaseFraction: 0 };
    expect([11, 12, 13].map((t) => buildWorkThisTurn(order, t))).toEqual([25, 25, 25]);
    expect(buildWorkThisTurn(order, 14)).toBe(25);
  });

  it("never buys more than paid plus refundable remainder after a cancellation", () => {
    // Bought through turn 12 of a smooth order, then cancelled: the refund is
    // 75% of the undelivered half, so bought + refund stays under cost.
    const order = { costPaidAnchor: 100, startTurn: 10, onlineTurn: 14, smooth: true };
    const bought = [11, 12].reduce((s, t) => s + buildWorkThisTurn(order, t), 0);
    const refund = 0.75 * 100 * (1 - 0.5);
    expect(bought + refund).toBeLessThanOrEqual(100);
  });

  it("buys an instant order once and ignores unpaid or invalid orders", () => {
    expect(buildWorkThisTurn({ costPaidAnchor: 50, startTurn: 5, onlineTurn: 5 }, 5)).toBe(50);
    expect(buildWorkThisTurn({ costPaidAnchor: 50, startTurn: 5, onlineTurn: 5 }, 6)).toBe(0);
    expect(buildWorkThisTurn({ costPaidAnchor: 0, startTurn: 1, onlineTurn: 3 }, 2)).toBe(0);
    expect(buildWorkThisTurn({ costPaidAnchor: NaN, startTurn: 1, onlineTurn: 3 }, 2)).toBe(0);
  });

  it("splits a country's work over the basket, local services on the sector's state", () => {
    const [us] = investmentBuyerFunding(
      [
        {
          countryId: "US",
          stateId: "TX",
          buildQueue: [{ costPaidAnchor: 100, startTurn: 0, onlineTurn: 1, smooth: true }],
        },
        {
          countryId: "",
          stateId: "CA",
          buildQueue: [{ costPaidAnchor: 999, startTurn: 0, onlineTurn: 1 }],
        },
      ],
      1
    );
    expect(us.countryId).toBe("US");
    expect(us.fundingLocal).toBeCloseTo(100);
    const construction = us.lines.find((l) => l.commodity === "construction_services");
    expect(construction).toMatchObject({ book: "state:TX" });
    expect(construction!.amountLocal).toBeCloseTo(
      100 * CAPITAL_GOODS_BASKET.construction_services!
    );
    expect(us.lines.find((l) => l.commodity === "steel")).toMatchObject({ book: "world" });
  });

  it("basket weights sum to one", () => {
    const total = Object.values(CAPITAL_GOODS_BASKET).reduce((a, b) => a + (b ?? 0), 0);
    expect(total).toBeCloseTo(1);
  });

  it("circulates full costPaidAnchor for regular calendar orders and respects explicit zero-budget conversions", () => {
    const dominantOrder = {
      costPaidAnchor: 1_000,
      materialBudgetAnchor: 200,
      startTurn: 10,
      onlineTurn: 14,
      smooth: true,
    };
    const slices = [11, 12, 13, 14].map((t) => buildWorkThisTurn(dominantOrder, t));
    expect(slices).toEqual([250, 250, 250, 250]);
    expect(slices.reduce((a, b) => a + b, 0)).toBeCloseTo(1_000);

    const zeroBudgetConversion = {
      costPaidAnchor: 500,
      materialBudgetAnchor: 0,
      startTurn: 10,
      onlineTurn: 12,
      smooth: true,
    };
    expect(buildWorkThisTurn(zeroBudgetConversion, 11)).toBe(0);
  });

  it("keeps local services separate when construction sites share a basket", () => {
    const site = (countryId: string, stateId: string, costPaidAnchor: number) => ({
      countryId,
      stateId,
      buildQueue: [{ costPaidAnchor, startTurn: 2, onlineTurn: 3 }],
    });
    const funding = investmentBuyerFunding(
      [
        site("US", "TX", 8),
        site("CA", "ON", 4),
        site("US", "NY", 12),
        site("US", "TX", 4),
        site("CA", "", 8),
      ],
      3,
      { steel: 0.25, construction_services: 0.75, iron: 0, software: -1 }
    );
    expect(funding).toEqual([
      {
        countryId: "CA",
        fundingLocal: 6,
        lines: [
          { commodity: "construction_services", book: "state:ON", amountLocal: 3 },
          { commodity: "steel", book: "world", amountLocal: 3 },
        ],
      },
      {
        countryId: "US",
        fundingLocal: 24,
        lines: [
          { commodity: "construction_services", book: "state:NY", amountLocal: 9 },
          { commodity: "construction_services", book: "state:TX", amountLocal: 9 },
          { commodity: "steel", book: "world", amountLocal: 6 },
        ],
      },
    ]);
  });

  it("routes capex demand through each sector's specific BOM and reconciles totals", () => {
    const [us] = investmentBuyerFunding(
      [
        {
          countryId: "US",
          stateId: "TX",
          sectorType: "construction",
          buildQueue: [
            {
              costPaidAnchor: 500,
              materialBudgetAnchor: 100,
              startTurn: 0,
              onlineTurn: 1,
              smooth: true,
            },
          ],
        },
        {
          countryId: "US",
          stateId: "NY",
          sectorType: "financial",
          buildQueue: [
            {
              costPaidAnchor: 100,
              materialBudgetAnchor: 100,
              startTurn: 0,
              onlineTurn: 1,
              smooth: true,
            },
          ],
        },
      ],
      1
    );

    expect(us.fundingLocal).toBeCloseTo(600, 6);
    const lineSum = us.lines.reduce((sum, l) => sum + l.amountLocal, 0);
    expect(lineSum).toBeCloseTo(us.fundingLocal, 6);
    // Construction order requests zero construction_services; only the NY financial order requests it.
    expect(
      us.lines.find((l) => l.commodity === "construction_services" && l.book === "state:TX")
    ).toBeUndefined();
    expect(
      us.lines.find((l) => l.commodity === "construction_services" && l.book === "state:NY")
        ?.amountLocal
    ).toBeCloseTo(16, 6);
    // 500 * 0.34 (construction) + 100 * 0.06 (financial) = 176.
    expect(us.lines.find((l) => l.commodity === "vehicles")?.amountLocal).toBeCloseTo(176, 6);
    // 500 * 0.08 (construction) + 100 * 0.34 (financial) = 74.
    expect(us.lines.find((l) => l.commodity === "software")?.amountLocal).toBeCloseTo(74, 6);
  });
});
