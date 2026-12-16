import { describe, expect, it } from "vitest";
import { producerInputBidLimit } from "./inputBidRules";

describe("producer input buying headroom", () => {
  it.each([undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 80])(
    "keeps reference headroom when the clearing price is absent or lower (%s)",
    (clearingUnitPrice) => {
      expect(
        producerInputBidLimit({ referenceUnitPrice: 100, headroom: 1.25, clearingUnitPrice })
      ).toBe(125);
    }
  );

  it("does not strand a buyer just above yesterday's clearing price", () => {
    const bid = producerInputBidLimit({
      referenceUnitPrice: 100,
      headroom: 1.25,
      clearingUnitPrice: 150,
    });
    expect(bid).toBe(187.5);
    expect(bid).toBeGreaterThan(151);
  });

  it("caps clearing-based bids against the independent reference", () => {
    expect(
      producerInputBidLimit({ referenceUnitPrice: 100, headroom: 1.25, clearingUnitPrice: 1000 })
    ).toBe(500);
  });

  it("lets economic willingness to pay lift a bid above a stale 1.25x local reference", () => {
    // Stale CA freight reference 3750 (1.25x = 4687.50) vs profitable buyer
    // able to pay 7500 per TEU: bid limit rises to 7500 instead of blocking sales.
    expect(
      producerInputBidLimit({
        referenceUnitPrice: 3750,
        headroom: 1.25,
        economicCapUnitPrice: 7500,
      })
    ).toBe(7500);
  });

  it("keeps no extra markup when configured with no headroom", () => {
    expect(
      producerInputBidLimit({ referenceUnitPrice: 100, headroom: 1, clearingUnitPrice: 150 })
    ).toBe(150);
  });
});
