import { describe, expect, it } from "vitest";
import { advanceProducerEconomy, type ProductionPlan } from "./production";
import {
  buildShortageAskConfig,
  countryBookPressure,
  homeShopperPrice,
  shortageAsk,
  shortageAskStep,
  SHORTAGE_ASK_DEFAULT_MAX_STEP,
  SHORTAGE_ASK_MAX_STEP_CAP,
} from "./shortageAskRules";
import type { MarketAccount, PurchaseOrder } from "./rules";

describe("shortage ask rules", () => {
  it("steps a sold-out seller above the clearing when buyers went short", () => {
    // Iron on turn 673: 34% of orders unfilled, so requested / delivered = 1.52.
    const pressure = 1 / 0.66;
    expect(shortageAskStep({ pressure, soldOut: true })).toBe(SHORTAGE_ASK_DEFAULT_MAX_STEP);
    expect(
      shortageAsk({ clearingUnitPrice: 46, referenceUnitPrice: 217, pressure, soldOut: true })
    ).toBeCloseTo(46 * 1.06);
  });

  it("scales the step with the unfilled share below the cap", () => {
    expect(shortageAskStep({ pressure: 1.1, soldOut: true })).toBeCloseTo(0.025);
    expect(shortageAskStep({ pressure: 1.6, soldOut: true, maxStep: 0.1 })).toBeCloseTo(0.1);
    expect(shortageAskStep({ pressure: 2, soldOut: true, maxStep: 0.2 })).toBeCloseTo(
      SHORTAGE_ASK_MAX_STEP_CAP
    );
  });

  it("does not raise or hold above clearing when the seller's own state market is oversupplied", () => {
    expect(
      shortageAskStep({ pressure: 1.5, soldOut: true, localOversupplied: true, maxStep: 0.2 })
    ).toBe(0);
    expect(
      shortageAsk({
        clearingUnitPrice: 120.94,
        referenceUnitPrice: 123.31,
        pressure: 1.17,
        soldOut: true,
        ownAskUnitPrice: 126.11,
        holdOwnAskOnSellout: true,
        localOversupplied: true,
      })
    ).toBe(120.94);
  });

  it("holds the clearing when the lane cleared, the seller had stock left, or there is no reading", () => {
    const base = { clearingUnitPrice: 46, referenceUnitPrice: 217 };
    expect(shortageAsk({ ...base, pressure: 1, soldOut: true })).toBe(46);
    expect(shortageAsk({ ...base, pressure: 1.02, soldOut: true })).toBe(46);
    expect(shortageAsk({ ...base, pressure: 1.5, soldOut: false })).toBe(46);
    expect(shortageAsk({ ...base, pressure: undefined, soldOut: true })).toBe(46);
    expect(shortageAsk({ ...base, pressure: Number.NaN, soldOut: true })).toBe(46);
  });

  it("never passes the ceiling and never lowers a price already above it", () => {
    expect(
      shortageAsk({ clearingUnitPrice: 640, referenceUnitPrice: 217, pressure: 2, soldOut: true })
    ).toBeCloseTo(651);
    expect(
      shortageAsk({ clearingUnitPrice: 700, referenceUnitPrice: 217, pressure: 2, soldOut: true })
    ).toBe(700);
    expect(
      shortageAsk({
        clearingUnitPrice: 320,
        referenceUnitPrice: 217,
        pressure: 2,
        soldOut: true,
        maxMultiplier: 1.5,
      })
    ).toBeCloseTo(325.5);
  });

  it("steps a sold-out seller from its own last ask when that is above the clearing (stage 2)", () => {
    // Ordnance on turn 701: clearing 2819, most sellers had sold out at 1.1x the prior clearing.
    const base = { clearingUnitPrice: 2819, referenceUnitPrice: 39095, pressure: 2, maxStep: 0.1 };
    expect(shortageAsk({ ...base, soldOut: true, ownAskUnitPrice: 3101 })).toBeCloseTo(3101 * 1.1);
    expect(shortageAsk({ ...base, soldOut: true, ownAskUnitPrice: 2480 })).toBeCloseTo(2819 * 1.1);
    expect(shortageAsk({ ...base, soldOut: false, ownAskUnitPrice: 3101 })).toBe(2819);
    expect(shortageAsk({ ...base, pressure: 1, soldOut: true, ownAskUnitPrice: 3101 })).toBe(2819);
    expect(
      shortageAsk({ ...base, referenceUnitPrice: 700, soldOut: true, ownAskUnitPrice: 3101 })
    ).toBe(3101);
  });

  it("holds a sold-out pure-auto seller's own ask on cleared and lightly tight lanes", () => {
    const base = { clearingUnitPrice: 3734, referenceUnitPrice: 5200, ownAskUnitPrice: 4035 };
    // Cleared (1.0) through the CLEARED_PRESSURE band (1.018, 1.02): hold own ask.
    expect(shortageAsk({ ...base, pressure: 1, soldOut: true, holdOwnAskOnSellout: true })).toBe(
      4035
    );
    expect(
      shortageAsk({ ...base, pressure: 1.018, soldOut: true, holdOwnAskOnSellout: true })
    ).toBe(4035);
    expect(shortageAsk({ ...base, pressure: 1.02, soldOut: true, holdOwnAskOnSellout: true })).toBe(
      4035
    );
    // Just above CLEARED_PRESSURE steps smoothly upward from own ask with no cliff.
    expect(
      shortageAsk({ ...base, pressure: 1.03, soldOut: true, holdOwnAskOnSellout: true })
    ).toBeCloseTo(4035 * (1 + 0.25 * 0.03));
    // Unsold sellers, cheaper own asks, or missing/sub-1 pressure still drop to clearing.
    expect(
      shortageAsk({ ...base, pressure: 1.018, soldOut: false, holdOwnAskOnSellout: true })
    ).toBe(3734);
    expect(
      shortageAsk({
        ...base,
        ownAskUnitPrice: 3500,
        pressure: 1.018,
        soldOut: true,
        holdOwnAskOnSellout: true,
      })
    ).toBe(3734);
    expect(
      shortageAsk({ ...base, pressure: undefined, soldOut: true, holdOwnAskOnSellout: true })
    ).toBe(3734);
    expect(shortageAsk({ ...base, pressure: 0.9, soldOut: true, holdOwnAskOnSellout: true })).toBe(
      3734
    );
  });

  it("reads home-country shortage from funded over filled, capped, ignoring unfunded orders", () => {
    expect(countryBookPressure([])).toBeUndefined();
    expect(
      countryBookPressure([
        { countryId: "CA", commodity: "electronics", requested: 25, funded: 23, filled: 9 },
        { countryId: "US", commodity: "electronics", requested: 30, funded: 30, filled: 30 },
        { countryId: "DE", commodity: "electronics", requested: 10, funded: 0, filled: 0 },
        { countryId: "GB", commodity: "software", requested: 8, filled: 4 },
      ])
    ).toEqual({ "CA|electronics": 2, "US|electronics": 1, "GB|software": 2 });
  });

  it("puts the home-country pressure map in the shortage ask config when books are supplied", () => {
    const withBooks = buildShortageAskConfig({
      pressureByLane: { "electronics|world": 1 },
      books: [{ countryId: "CA", commodity: "electronics", funded: 20, filled: 10 }],
      stateBalances: new Map(),
      isLocalScoped: () => false,
    });
    expect(withBooks.countryPressureByCountryCommodity).toEqual({ "CA|electronics": 2 });
    const withoutBooks = buildShortageAskConfig({
      pressureByLane: { "electronics|world": 1 },
      stateBalances: new Map(),
      isLocalScoped: () => false,
    });
    expect(withoutBooks.countryPressureByCountryCommodity).toBeUndefined();
  });

  it("from 0.21x reference reaches the 0.6x market floor in about 18 turns at the default step", () => {
    let price = 46;
    let turns = 0;
    while (price < 0.6 * 217 && turns < 100) {
      price = shortageAsk({
        clearingUnitPrice: price,
        referenceUnitPrice: 217,
        pressure: 1.5,
        soldOut: true,
      });
      turns++;
    }
    expect(turns).toBe(18);
  });
});

// A mine that sold all 10 units it offered last turn at 46, in a lane where
// buyers asked for 15 and got 10. It has no stock left over.
const mine = (changes: Partial<ProductionPlan> = {}): ProductionPlan => ({
  id: "mine",
  accountId: "corp",
  capacityUnits: 10,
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
      policy: { kind: "automatic", targetMarkup: 0 },
      referenceUnitPrice: 217,
      storable: true,
    },
  ],
  inputStock: [],
  outputStock: [],
  recentSoldUnits: 10,
  recentSoldByOutput: { "iron|world": 10 },
  ...changes,
});
const buyer: PurchaseOrder = {
  id: "mill",
  accountId: "buyers",
  commodity: "iron",
  book: "world",
  units: 15,
  maximumUnitPrice: 600,
};
const accounts: MarketAccount[] = [
  { id: "corp", cash: 0 },
  { id: "households", cash: 0 },
  { id: "services", cash: 0 },
  { id: "buyers", cash: 10_000 },
];
const settle = (
  over: Partial<Parameters<typeof advanceProducerEconomy>[0]> = {},
  plan: Partial<ProductionPlan> = {}
) =>
  advanceProducerEconomy({
    turn: 2,
    accounts,
    producers: [mine(plan)],
    externalOrders: [buyer],
    clearingPriceByLane: { "iron|world": 46 },
    stockCoverTurns: 1,
    ...over,
  });
const ask = (result: ReturnType<typeof settle>) =>
  result.tradeReceipt.offers.find((o) => o.commodity === "iron")!.unitPrice;

describe("shortage ask in the settlement", () => {
  it("is off unless passed: the settlement is identical", () => {
    expect(JSON.stringify(settle({ shortageAsk: undefined }))).toBe(JSON.stringify(settle()));
    expect(ask(settle())).toBe(46);
  });

  it("raises a sold-out automatic ask in a short lane, and the buyer pays it", () => {
    const run = settle({ shortageAsk: { pressureByLane: { "iron|world": 1.5 } } });
    expect(ask(run)).toBeCloseTo(48.76);
    const iron = run.prices.find((p) => p.commodity === "iron")!;
    expect(iron.value / iron.units).toBeCloseTo(48.76);
  });

  it("leaves the ask at the clearing when the lane cleared or the mine had stock left", () => {
    expect(ask(settle({ shortageAsk: { pressureByLane: { "iron|world": 1 } } }))).toBe(46);
    const stocked = settle(
      { shortageAsk: { pressureByLane: { "iron|world": 1.5 } } },
      { outputStock: [{ commodity: "iron", book: "world", units: 5 }] }
    );
    expect(ask(stocked)).toBeLessThanOrEqual(46);
  });

  it("at stage 2 a sold-out mine steps from its own last ask, not the clearing", () => {
    const run = settle(
      { shortageAsk: { pressureByLane: { "iron|world": 1.5 } } },
      { recentAskByOutput: { "iron|world": 50 } }
    );
    expect(ask(run)).toBeCloseTo(53);
  });

  it("never raises a manual price", () => {
    const manual = settle(
      { shortageAsk: { pressureByLane: { "iron|world": 2 } } },
      {
        outputs: [
          {
            commodity: "iron",
            unitsPerOutput: 1,
            book: "world",
            policy: { kind: "manual", unitPrice: 40 },
            referenceUnitPrice: 217,
            storable: true,
          },
        ],
      }
    );
    expect(ask(manual)).toBe(40);
  });

  it("stops sold-out pure-auto sellers from spiraling down toward a cheaper competitor", () => {
    const lane = "real_estate_services|country:US";
    const cheapSeller = (units: number): ProductionPlan => ({
      id: "cheap",
      accountId: "corp-cheap",
      capacityUnits: units,
      activeFraction: 1,
      outputMultiplier: 1,
      labourCost: 0,
      otherOperatingCost: 0,
      labourRecipientAccountId: "households",
      operatingRecipientAccountId: "services",
      inputs: [],
      outputs: [
        {
          commodity: "real_estate_services",
          unitsPerOutput: 1,
          book: "country:US",
          policy: { kind: "manual", unitPrice: 3200 },
          referenceUnitPrice: 5200,
          storable: false,
        },
      ],
      inputStock: [],
      outputStock: [],
    });
    const autoSeller = (
      recentAsk: number,
      recentSold: number,
      recentOffered: number
    ): ProductionPlan => ({
      id: "auto",
      accountId: "corp-auto",
      capacityUnits: 60,
      activeFraction: 1,
      outputMultiplier: 1,
      labourCost: 0,
      otherOperatingCost: 0,
      labourRecipientAccountId: "households",
      operatingRecipientAccountId: "services",
      inputs: [],
      outputs: [
        {
          commodity: "real_estate_services",
          unitsPerOutput: 1,
          book: "country:US",
          policy: { kind: "automatic", targetMarkup: 0 },
          referenceUnitPrice: 5200,
          storable: false,
        },
      ],
      inputStock: [],
      outputStock: [],
      recentSoldUnits: recentSold,
      recentSoldByOutput: { [lane]: recentSold },
      recentAskByOutput: { [lane]: recentAsk },
      recentOfferedByOutput: { [lane]: recentOffered },
    });
    const simAccounts: MarketAccount[] = [
      { id: "corp-cheap", cash: 0 },
      { id: "corp-auto", cash: 0 },
      { id: "households", cash: 0 },
      { id: "services", cash: 0 },
      { id: "buyers", cash: 10_000_000 },
    ];

    let clearing = 3680; // volume-weighted average of 40 @ 3200 and 60 @ 4000
    let lastAsk = 4000;
    let lastSold = 60;
    let lastOffered = 60;
    // Across tight (1.018) and exactly cleared (1.0) turns, the sold-out Auto seller holds 4000.
    for (const [turn, pressure, demandUnits] of [
      [2, 1.018, 101.8],
      [3, 1.018, 101.8],
      [4, 1.0, 100],
      [5, 1.0, 100],
    ] as const) {
      const run = advanceProducerEconomy({
        turn,
        accounts: simAccounts,
        producers: [cheapSeller(40), autoSeller(lastAsk, lastSold, lastOffered)],
        externalOrders: [
          {
            id: "us-buyers",
            accountId: "buyers",
            commodity: "real_estate_services",
            book: "country:US",
            units: demandUnits,
            maximumUnitPrice: 4500,
          },
        ],
        clearingPriceByLane: { [lane]: clearing },
        shortageAsk: { pressureByLane: { [lane]: pressure } },
        stockCoverTurns: 1,
      });
      const autoProd = run.producers.find((p) => p.id === "auto")!.products[0];
      expect(autoProd.askingUnitPrice).toBeCloseTo(4000);
      expect(autoProd.soldUnits).toBeCloseTo(60);
      lastAsk = autoProd.askingUnitPrice;
      lastSold = autoProd.soldUnits;
      lastOffered = autoProd.offeredUnits;
      const lanePrice = run.prices.find((p) => p.commodity === "real_estate_services")!;
      clearing = lanePrice.value / lanePrice.units;
    }

    // When demand genuinely drops into a glut, the seller fails to sell out and releases the hold.
    const glutTurn = advanceProducerEconomy({
      turn: 6,
      accounts: simAccounts,
      producers: [cheapSeller(40), autoSeller(lastAsk, lastSold, lastOffered)],
      externalOrders: [
        {
          id: "us-buyers",
          accountId: "buyers",
          commodity: "real_estate_services",
          book: "country:US",
          units: 70,
          maximumUnitPrice: 4500,
        },
      ],
      clearingPriceByLane: { [lane]: clearing },
      shortageAsk: { pressureByLane: { [lane]: 1.0 } },
      stockCoverTurns: 1,
    });
    const glutProd = glutTurn.producers.find((p) => p.id === "auto")!.products[0];
    expect(glutProd.soldUnits).toBeLessThan(60);
    const glutLanePrice = glutTurn.prices.find((p) => p.commodity === "real_estate_services")!;
    const glutClearing = glutLanePrice.value / glutLanePrice.units;

    const afterGlut = advanceProducerEconomy({
      turn: 7,
      accounts: simAccounts,
      producers: [
        cheapSeller(40),
        autoSeller(glutProd.askingUnitPrice, glutProd.soldUnits, glutProd.offeredUnits),
      ],
      externalOrders: [
        {
          id: "us-buyers",
          accountId: "buyers",
          commodity: "real_estate_services",
          book: "country:US",
          units: 70,
          maximumUnitPrice: 4500,
        },
      ],
      clearingPriceByLane: { [lane]: glutClearing },
      shortageAsk: { pressureByLane: { [lane]: 1.0 } },
      stockCoverTurns: 1,
    });
    const releasedAsk = afterGlut.producers.find((p) => p.id === "auto")!.products[0]
      .askingUnitPrice;
    expect(releasedAsk).toBeLessThan(4000);
    expect(releasedAsk).toBeCloseTo(glutClearing);
  });

  it("uses the seller's home-country shortage on a world-book output when the world lane cleared", () => {
    const shortageAsk = {
      pressureByLane: { "iron|world": 1 },
      countryPressureByCountryCommodity: { "CA|iron": 2, "US|iron": 1 },
    };
    const canadian = settle({
      shortageAsk,
      countryOfProducer: (id) => (id === "mine" ? "CA" : undefined),
    });
    expect(ask(canadian)).toBeCloseTo(48.76);
    // A seller in a country whose buyers were fully filled stays at the clearing.
    const american = settle({ shortageAsk, countryOfProducer: () => "US" });
    expect(ask(american)).toBe(46);
    // Without a country reading the world lane alone decides.
    const unknown = settle({ shortageAsk, countryOfProducer: () => undefined });
    expect(ask(unknown)).toBe(46);
  });

  describe("when cheap world supply cannot reach the seller's own country", () => {
    const shoppers = {
      accountId: "families",
      countryId: "CA",
      spendFraction: 1,
      products: [
        { commodity: "iron", book: "world", maximumUnitPrice: 57, weight: 1, eligibleOfferIds: [] },
      ],
    };
    const rival = mine({
      id: "rival",
      capacityUnits: 1_000,
      recentSoldUnits: 15,
      recentSoldByOutput: { "iron|world": 15 },
    });
    const run = (markup: number, cash: number) =>
      settle({
        producers: [
          mine({
            outputs: [
              { ...mine().outputs[0], policy: { kind: "automatic", targetMarkup: markup } },
            ],
            recentAskByOutput: { "iron|world": 46 },
          }),
          rival,
        ],
        accounts: [...accounts, { id: "families", cash }],
        households: [shoppers],
        postureAnchorByLane: { "iron|world": 46 },
        shortageAsk: {
          pressureByLane: { "iron|world": 1 },
          countryPressureByCountryCommodity: { "CA|iron": 2 },
          maxStep: 0.1,
        },
        countryOfProducer: (id) => (id === "mine" ? "CA" : "US"),
      });

    it("keeps the raise whatever premium the seller chose", () => {
      for (const markup of [0, 0.15]) expect(ask(run(markup, 5_000))).toBeCloseTo(50.6);
    });

    it("keeps a chosen discount below the raise", () => {
      expect(ask(run(-0.05, 5_000))).toBeCloseTo(50.6 * 0.95);
    });

    it("drops the raise when shoppers at home would not take everything", () => {
      expect(ask(run(0.15, 100))).toBeLessThan(50);
    });
  });

  it("finds the price at which shoppers would take everything on offer", () => {
    const orders = [
      { units: 5, maximumUnitPrice: 10 },
      { units: 50, maximumUnitPrice: 20, maximumSpend: 100 },
    ];
    expect(homeShopperPrice(orders, 5)).toBe(20);
    expect(homeShopperPrice(orders, 8)).toBe(10);
    expect(homeShopperPrice(orders, 11)).toBeUndefined();
    expect(homeShopperPrice(orders, 0)).toBeUndefined();
  });

  it("does not compound a non-zero posture markup on a cleared lane", () => {
    const run = settle(
      {
        clearingPriceByLane: { "iron|world": 100 },
        shortageAsk: { pressureByLane: { "iron|world": 1 } },
      },
      {
        recentAskByOutput: { "iron|world": 110 },
        outputs: [
          {
            commodity: "iron",
            unitsPerOutput: 1,
            book: "world",
            policy: { kind: "automatic", targetMarkup: 0.1 },
            referenceUnitPrice: 217,
            storable: true,
          },
        ],
      }
    );
    expect(ask(run)).toBeCloseTo(110);
  });
});
