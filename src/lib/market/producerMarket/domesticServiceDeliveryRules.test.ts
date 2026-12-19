import { describe, expect, it } from "vitest";
import { settleProducerMarket } from "./rules";
import {
  computeCrossStateServiceDeliveryCosts,
  crossStateDeliveryRate,
  DOMESTIC_SERVICE_CROSS_STATE_COST_PER_HOP,
  DOMESTIC_SERVICE_CROSS_STATE_MAX_SHARE,
  isCrossStatePricedDomesticService,
  producerIdFromOfferId,
} from "./domesticServiceDeliveryRules";
import { UNREACHABLE_HOP_EQUIV } from "@/lib/logistics/sourcingConstants";

describe("domesticServiceDeliveryRules and state-first domestic services", () => {
  it("classifies healthcare, real estate, and construction as cross-state priced domestic services", () => {
    expect(isCrossStatePricedDomesticService("healthcare_services")).toBe(true);
    expect(isCrossStatePricedDomesticService("real_estate_services")).toBe(true);
    expect(isCrossStatePricedDomesticService("construction_services")).toBe(true);
    expect(isCrossStatePricedDomesticService("freight")).toBe(false);
    expect(isCrossStatePricedDomesticService("steel")).toBe(false);
  });

  it("extracts producer plan id from offer ids without regex", () => {
    expect(producerIdFromOfferId('["plan-hi","output","healthcare_services"]')).toBe("plan-hi");
    expect(producerIdFromOfferId("plain-offer-id")).toBeNull();
  });

  it("prices same-state at 0, adjacent mainland states by hop count, and HI sea-leg at 6 hops", () => {
    expect(crossStateDeliveryRate("US", "CA", "CA")).toBe(0);
    expect(crossStateDeliveryRate("US", "HI", "HI")).toBe(0);
    expect(crossStateDeliveryRate("US", "CA", "NV")).toBeCloseTo(
      DOMESTIC_SERVICE_CROSS_STATE_COST_PER_HOP,
      8
    );
    expect(crossStateDeliveryRate("US", "HI", "CA")).toBeCloseTo(
      Math.min(
        DOMESTIC_SERVICE_CROSS_STATE_MAX_SHARE,
        UNREACHABLE_HOP_EQUIV * DOMESTIC_SERVICE_CROSS_STATE_COST_PER_HOP
      ),
      8
    );
  });

  it("clears healthcare state-first so local mainland clinics fill before Hawaii clinics, and charges HI 24% on cross-state residual fills", () => {
    const settled = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "buyer-ca", cash: 10_000 },
        { id: "seller-hi", cash: 0 },
        { id: "seller-ca", cash: 0 },
      ],
      offers: [
        // HI is cheaper on the national book, but CA local buyer clears CA first.
        {
          id: '["plan-hi","output","healthcare_services"]',
          accountId: "seller-hi",
          commodity: "healthcare_services",
          book: "country:US",
          countryId: "US",
          stateId: "HI",
          units: 100,
          unitPrice: 10,
        },
        {
          id: '["plan-ca","output","healthcare_services"]',
          accountId: "seller-ca",
          commodity: "healthcare_services",
          book: "country:US",
          countryId: "US",
          stateId: "CA",
          units: 40,
          unitPrice: 12,
        },
      ],
      orders: [
        {
          id: "order-ca-health",
          accountId: "buyer-ca",
          commodity: "healthcare_services",
          book: "country:US",
          countryId: "US",
          stateId: "CA",
          units: 100,
          maximumUnitPrice: 20,
        },
      ],
    });

    const caOffer = settled.offers.find((o) => o.id.includes("plan-ca"))!;
    const hiOffer = settled.offers.find((o) => o.id.includes("plan-hi"))!;
    // All 40 CA units filled locally first; residual 60 units spilled to HI.
    expect(caOffer.soldUnits).toBeCloseTo(40, 8);
    expect(hiOffer.soldUnits).toBeCloseTo(60, 8);

    const costs = computeCrossStateServiceDeliveryCosts(
      settled.tradeReceipt,
      new Map([
        ["plan-hi", "sector-hi"],
        ["plan-ca", "sector-ca"],
      ])
    );
    // CA same-state fill has 0 cross-state delivery cost.
    expect(costs.get("sector-ca") ?? 0).toBe(0);
    // HI residual 60 units x $10 = $600 revenue x 24% (6 sea hops) = $144 delivery charge.
    expect(costs.get("sector-hi")).toBeCloseTo(600 * 0.24, 8);
  });
});
