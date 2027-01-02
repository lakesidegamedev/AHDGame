import { describe, expect, it } from "vitest";
import { advanceProducerEconomy, type ProductionPlan } from "./production";
import { producerInputBidLimit } from "./inputBidRules";

/**
 * Headless Boreal Freight Ontario (Turns 410-419) replay gate:
 * - Canada has cheap domestic surplus oil (100/unit) while world oil trades at 500/unit.
 * - Initial CA freight reference is depressed (3,750/TEU) while Boreal's full cost is higher.
 * - Pass criteria: Boreal buys domestic Canadian oil first (homeCountryFirst), sells near
 *   full nameplate volume (>= 95% of 100 TEU) with a lowest price of cost plus 5% without buyer bid caps
 *   blocking the trade, and earns positive operating profit without shrinking output.
 */
describe("Boreal Freight Ontario replay gate", () => {
  it("clears near full volume at positive operating profit using domestic oil and economic buyer bids", () => {
    const caFreightRef = 3750;
    const buyerBidLimit = producerInputBidLimit({
      referenceUnitPrice: caFreightRef,
      headroom: 1.25,
      economicCapUnitPrice: 8000,
    });
    expect(buyerBidLimit).toBeGreaterThanOrEqual(7500);

    const borealPlan: ProductionPlan = {
      id: "boreal-ca-on",
      accountId: "boreal-corp",
      stateId: "CA_ON",
      capacityUnits: 100,
      activeFraction: 1,
      outputMultiplier: 1,
      labourCost: 200_000,
      otherOperatingCost: 150_000,
      labourRecipientAccountId: "ca-households",
      operatingRecipientAccountId: "ca-services",
      inputs: [
        {
          commodity: "oil",
          unitsPerOutput: 5,
          book: "world",
          maximumUnitPrice: 600,
        },
      ],
      outputs: [
        {
          commodity: "freight",
          unitsPerOutput: 1,
          book: "country:CA",
          policy: { kind: "automatic", targetMarkup: 0 },
          floorMarkup: 0.05,
          referenceUnitPrice: caFreightRef,
          storable: false,
        },
      ],
      unitCostByOutput: { "freight|country:CA": 4000 },
      inputStock: [],
      outputStock: [],
    };

    const result = advanceProducerEconomy({
      turn: 419,
      countryOfProducer: () => "CA",
      accounts: [
        { id: "boreal-corp", cash: 2_000_000 },
        { id: "ca-oil-seller", cash: 0 },
        { id: "world-oil-seller", cash: 0 },
        { id: "foreign-oil-buyer", cash: 2_000_000 },
        { id: "ca-freight-buyer", cash: 2_000_000 },
        { id: "ca-households", cash: 0 },
        { id: "ca-services", cash: 0 },
      ],
      producers: [borealPlan],
      externalOffers: [
        {
          id: "ca-oil-offer",
          accountId: "ca-oil-seller",
          countryId: "CA",
          commodity: "oil",
          book: "world",
          units: 1000,
          unitPrice: 100,
        },
        {
          id: "world-oil-offer",
          accountId: "world-oil-seller",
          countryId: "US",
          commodity: "oil",
          book: "world",
          units: 5000,
          unitPrice: 500,
        },
      ],
      externalOrders: [
        {
          // Alphabetically earlier foreign oil buyer trying to drain Canada's cheap oil
          id: "000-foreign-oil-buyer",
          accountId: "foreign-oil-buyer",
          countryId: "US",
          commodity: "oil",
          book: "world",
          units: 1000,
          maximumUnitPrice: 600,
          priority: 1,
        },
        {
          id: "ca-buyer-freight-order",
          accountId: "ca-freight-buyer",
          countryId: "CA",
          commodity: "freight",
          book: "country:CA",
          units: 100,
          maximumUnitPrice: buyerBidLimit,
          priority: 2,
        },
      ],
    });

    const receipt = result.producers[0];
    expect(receipt).toBeDefined();
    // 1. Full nameplate volume produced and sold (no shrinking to survive!)
    expect(receipt.producedUnits).toBeCloseTo(100, 6);
    expect(receipt.soldUnits).toBeGreaterThanOrEqual(95);
    // 2. Bought domestic Canadian oil at 100/unit (500 units * 100 = 50,000), not 500/unit world oil
    expect(receipt.inputsConsumed).toBeCloseTo(50_000, 2);
    // 3. Positive operating profit with a lowest price of cost plus 5%
    expect(receipt.revenue).toBeGreaterThan(400_000);
    expect(receipt.profit).toBeGreaterThan(0);
  });
});
