import { describe, expect, it } from "vitest";
import { advanceProducerEconomy, type ProductionPlan } from "./production";
import type { MarketAccount, PurchaseOrder } from "./rules";

const baseAccounts = (buyerCash: number): MarketAccount[] => [
  { id: "seller", cash: 1000 },
  { id: "buyer", cash: buyerCash },
  { id: "consumer", cash: 100_000 },
  { id: "households", cash: 0 },
  { id: "services", cash: 0 },
];

describe("unserved demand buyer_budget attribution", () => {
  it("reports buyer_budget instead of not_delivered when a cash-empty buyer earns clearing revenue", () => {
    // Seller offers 100 fertilizers at 100. Buyer starts with 0 cash (so it cannot
    // fund input purchases during clearing) yet earns 5,000 in sales revenue from
    // an independent power plant, leaving its closing cash strongly positive.
    const sellerPlant: ProductionPlan = {
      id: "seller-fert",
      accountId: "seller",
      capacityUnits: 100,
      activeFraction: 1,
      outputMultiplier: 1,
      labourCost: 0,
      otherOperatingCost: 0,
      labourRecipientAccountId: "households",
      operatingRecipientAccountId: "services",
      inputs: [],
      outputs: [
        {
          commodity: "fertilizers",
          unitsPerOutput: 1,
          book: "world",
          policy: { kind: "manual", unitPrice: 100 },
          referenceUnitPrice: 100,
          storable: false,
        },
      ],
      inputStock: [],
      outputStock: [],
    };
    const buyerRevenuePlant: ProductionPlan = {
      id: "buyer-power",
      accountId: "buyer",
      capacityUnits: 50,
      activeFraction: 1,
      outputMultiplier: 1,
      labourCost: 0,
      otherOperatingCost: 0,
      labourRecipientAccountId: "households",
      operatingRecipientAccountId: "services",
      inputs: [],
      outputs: [
        {
          commodity: "energy",
          unitsPerOutput: 1,
          book: "world",
          policy: { kind: "manual", unitPrice: 100 },
          referenceUnitPrice: 100,
          storable: false,
        },
      ],
      inputStock: [],
      outputStock: [],
    };
    const buyerFarmPlant: ProductionPlan = {
      id: "buyer-farm",
      accountId: "buyer",
      capacityUnits: 50,
      activeFraction: 1,
      outputMultiplier: 1,
      labourCost: 0,
      otherOperatingCost: 0,
      labourRecipientAccountId: "households",
      operatingRecipientAccountId: "services",
      inputs: [
        {
          commodity: "fertilizers",
          unitsPerOutput: 1,
          book: "world",
          maximumUnitPrice: 120,
        },
      ],
      outputs: [
        {
          commodity: "food",
          unitsPerOutput: 1,
          book: "world",
          policy: { kind: "manual", unitPrice: 150 },
          referenceUnitPrice: 150,
          storable: false,
        },
      ],
      inputStock: [],
      outputStock: [],
    };
    const externalOrders: PurchaseOrder[] = [
      {
        id: "consumer-energy",
        accountId: "consumer",
        commodity: "energy",
        book: "world",
        units: 50,
        maximumUnitPrice: 120,
      },
      {
        id: "buyer-external-fert",
        accountId: "buyer",
        commodity: "fertilizers",
        book: "world",
        units: 40,
        maximumUnitPrice: 120,
      },
    ];

    const res = advanceProducerEconomy({
      turn: 871,
      accounts: baseAccounts(0),
      producers: [sellerPlant, buyerRevenuePlant, buyerFarmPlant],
      externalOrders,
    });

    // Buyer earned 5,000 from selling energy, so closing cash is positive despite 0 clearing budget.
    const buyerClosing = res.accounts.find((a) => a.id === "buyer")!.cash;
    expect(buyerClosing).toBe(5000);

    const sellerResult = res.producers.find((p) => p.id === "seller-fert")!;
    const fertProduct = sellerResult.products.find((p) => p.commodity === "fertilizers")!;
    expect(fertProduct.unsoldUnits).toBe(100);
    expect(fertProduct.unservedBy?.buyer_budget).toBeGreaterThan(0);
    expect(fertProduct.unservedBy?.not_delivered).toBeUndefined();
  });

  it("reports buyer_budget when a salesAdvance buyer exhausts its clearing credit line", () => {
    // Buyer starts with 0 cash and a profitable mill (20 steel at 20 using 20 iron at 10).
    // salesAdvanceAtClearing grants 200 of intra-turn credit so the mill buys 20 iron,
    // exhausting the credit line while closing with +200 cash from steel sales. A separate
    // 30-unit iron order from the same buyer goes unfilled and must report buyer_budget,
    // not not_delivered.
    const sellerPlant: ProductionPlan = {
      id: "seller-ore",
      accountId: "seller",
      capacityUnits: 100,
      activeFraction: 1,
      outputMultiplier: 1,
      labourCost: 0,
      otherOperatingCost: 0,
      labourRecipientAccountId: "households",
      operatingRecipientAccountId: "services",
      inputs: [],
      outputs: [
        {
          commodity: "iron",
          unitsPerOutput: 1,
          book: "world",
          policy: { kind: "manual", unitPrice: 10 },
          referenceUnitPrice: 10,
          storable: false,
        },
      ],
      inputStock: [],
      outputStock: [],
    };
    const buyerMill: ProductionPlan = {
      id: "buyer-mill",
      accountId: "buyer",
      capacityUnits: 20,
      activeFraction: 1,
      outputMultiplier: 1,
      labourCost: 0,
      otherOperatingCost: 0,
      labourRecipientAccountId: "households",
      operatingRecipientAccountId: "services",
      inputs: [
        {
          commodity: "iron",
          unitsPerOutput: 1,
          book: "world",
          maximumUnitPrice: 15,
        },
      ],
      outputs: [
        {
          commodity: "steel",
          unitsPerOutput: 1,
          book: "world",
          policy: { kind: "manual", unitPrice: 20 },
          referenceUnitPrice: 20,
          storable: false,
        },
      ],
      inputStock: [],
      outputStock: [],
      expectedUnitRevenue: 20,
    };
    const externalOrders: PurchaseOrder[] = [
      {
        id: "consumer-steel",
        accountId: "consumer",
        commodity: "steel",
        book: "world",
        units: 20,
        maximumUnitPrice: 25,
      },
      {
        id: "buyer-extra-iron",
        accountId: "buyer",
        commodity: "iron",
        book: "world",
        units: 30,
        maximumUnitPrice: 15,
      },
    ];

    const res = advanceProducerEconomy({
      turn: 871,
      accounts: baseAccounts(0),
      producers: [sellerPlant, buyerMill],
      externalOrders,
      clearingPriceByLane: { "iron|world": 10 },
      salesAdvanceAtClearing: true,
    });

    // Buyer earned 400 on steel and exhausted its 300 clearing advance across
    // 20 mill iron + 10 extra iron (closing cash = +100, remaining clearing budget = 0),
    // leaving 20 units of the extra iron order unfilled due to buyer_budget.
    expect(res.accounts.find((a) => a.id === "buyer")!.cash).toBeCloseTo(100, 6);
    const sellerResult = res.producers.find((p) => p.id === "seller-ore")!;
    const ironProduct = sellerResult.products.find((p) => p.commodity === "iron")!;
    expect(ironProduct.soldUnits).toBeCloseTo(30, 6);
    expect(ironProduct.unsoldUnits).toBeCloseTo(70, 6);
    expect(ironProduct.unservedBy?.buyer_budget).toBeCloseTo(20, 6);
    expect(ironProduct.unservedBy?.not_delivered).toBeUndefined();
  });

  it("keeps not_eligible when a funded buyer is blocked from an offer by account-pair rules", () => {
    const sellerPlant: ProductionPlan = {
      id: "seller-ore",
      accountId: "seller",
      capacityUnits: 50,
      activeFraction: 1,
      outputMultiplier: 1,
      labourCost: 0,
      otherOperatingCost: 0,
      labourRecipientAccountId: "households",
      operatingRecipientAccountId: "services",
      inputs: [],
      outputs: [
        {
          commodity: "iron",
          unitsPerOutput: 1,
          book: "world",
          policy: { kind: "manual", unitPrice: 10 },
          referenceUnitPrice: 10,
          storable: false,
        },
      ],
      inputStock: [],
      outputStock: [],
    };
    const externalOrders: PurchaseOrder[] = [
      {
        id: "blocked-buyer-iron",
        accountId: "buyer",
        commodity: "iron",
        book: "world",
        units: 30,
        maximumUnitPrice: 15,
      },
    ];

    const res = advanceProducerEconomy({
      turn: 871,
      accounts: baseAccounts(10_000),
      producers: [sellerPlant],
      externalOrders,
      blockedAccountPairs: [["buyer", ["seller"]]],
    });

    const sellerResult = res.producers.find((p) => p.id === "seller-ore")!;
    const ironProduct = sellerResult.products.find((p) => p.commodity === "iron")!;
    expect(ironProduct.unsoldUnits).toBe(50);
    // Blocked pairs leave the offer outside eligible sellers (not_eligible) or undelivered,
    // never misattributed to buyer_budget when the buyer still holds 10,000 in clearing cash.
    expect(ironProduct.unservedBy?.buyer_budget).toBeUndefined();
    expect(
      (ironProduct.unservedBy?.not_eligible ?? 0) + (ironProduct.unservedBy?.not_delivered ?? 0)
    ).toBe(30);
  });
});
