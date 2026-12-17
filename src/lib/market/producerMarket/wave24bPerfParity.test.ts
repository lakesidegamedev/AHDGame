import { afterEach, describe, expect, it, vi } from "vitest";
import { compileLaneQuoteBooks, quoteProducerOnLaneBook } from "./laneQuoteBook";
import { indexQuoteVolumes, quoteVolumesExcept } from "./productionPlan";
import { quoteProducer } from "./producerQuotes";
import { feasibleProductionSparse } from "./productionFeasibilityRules";
import { packRustMarket, type RustMarketInput } from "./rustBridge";
import { PreparedRustMarket, prepareRustSettleProducerMarket } from "./rustPreparedMarket";
import { advanceProducerEconomy, type ProductionPlan } from "./production";
import type { StageTimings } from "./stageTimings";

afterEach(() => vi.unstubAllEnvs());

describe("Wave 24B parity", () => {
  it("keeps compiled lane quotes bit exact across buyer and competitor prices", () => {
    let exactFallbacks = 0;
    for (let seed = 1; seed <= 160; seed++) {
      const demand = indexQuoteVolumes(
        [2, 4, 6, 8, 10].map((price, i) => ({
          commodity: "steel",
          book: "world",
          ownerId: seed % 4 === 0 && i === 2 ? "seller" : `buyer-${i}`,
          unitPrice: price + (seed % 3) * 0.25,
          units: (((seed * (i + 3)) % 13) + 1) / (seed > 80 ? 3 : 1),
        }))
      );
      const ownPrice = 3 + (seed % 6);
      const ownUnits = (1 + (seed % 9)) / (seed > 80 ? 7 : 1);
      const supply = indexQuoteVolumes([
        { commodity: "steel", book: "world", ownerId: "own", unitPrice: ownPrice, units: ownUnits },
        ...[1, 3, 5, 7, 9].map((price, i) => ({
          commodity: "steel",
          book: "world",
          ownerId: `other-${i}`,
          unitPrice: price + (seed % 4) * 0.5,
          units: (((seed * (i + 7)) % 11) + 1) / (seed > 80 ? 7 : 1),
        })),
      ]);
      const book = compileLaneQuoteBooks(demand, supply).get("steel|world");
      const exact = () =>
        quoteProducer({
          policy: { kind: "automatic", targetMarkup: seed % 2 ? 0.1 : -0.1 },
          referenceUnitPrice: 5,
          clearingUnitPrice: 6,
          variableUnitCost: 2,
          fixedCost: 1,
          offeredUnits: ownUnits,
          demand: quoteVolumesExcept(demand, "steel", "world", "seller").map(
            ({ unitPrice, units }) => ({ maximumUnitPrice: unitPrice, units })
          ),
          competitors: quoteVolumesExcept(supply, "steel", "world", "own"),
          demandSorted: true,
          competitorsSorted: true,
          buyerTieBreak: seed % 3 === 0,
          competitorsMatch: seed % 2 === 0,
        });
      const input = {
        ...exactInput(),
        offeredUnits: ownUnits,
        policy: { kind: "automatic" as const, targetMarkup: seed % 2 ? 0.1 : -0.1 },
        buyerTieBreak: seed % 3 === 0,
        competitorsMatch: seed % 2 === 0,
      };
      const actual = quoteProducerOnLaneBook(input, book, "seller", ownPrice, ownUnits, () => {
        exactFallbacks++;
        return exact();
      });
      expect(actual).toStrictEqual(exact());
    }
    expect(exactFallbacks).toBeLessThan(80);
  });

  it("keeps sparse feasibility equal across Rust and JS for grouped columns", () => {
    const request = {
      activities: [
        { id: "a", value: 5 },
        { id: "b", value: 5 },
        { id: "c", value: 3 },
      ],
      constraints: [
        {
          available: 2,
          entries: new Map([
            [0, 1],
            [1, 1],
            [2, 1],
          ]),
        },
        { available: 0.8, entries: new Map([[2, 1]]) },
      ],
    };
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
    const js = feasibleProductionSparse(request);
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const rust = feasibleProductionSparse(request);
    expect(rust).toStrictEqual(js);
  });

  it("keeps fractional sparse feasibility bit exact across hosts", () => {
    for (let seed = 1; seed <= 25; seed++) {
      const request = {
        activities: Array.from({ length: 5 }, (_, j) => ({
          id: `site-${j}`,
          value: 1 + ((seed * (j + 1)) % 7) / 3,
        })),
        constraints: Array.from({ length: 3 }, (_, i) => ({
          available: 0.25 + ((seed * (i + 2)) % 9) / 4,
          entries: new Map(
            Array.from(
              { length: 5 },
              (_, j) => [j, (((seed * (i + 1) * (j + 3)) % 7) - 2) / 3] as const
            )
          ),
        })),
      };
      vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
      const js = feasibleProductionSparse(request);
      vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
      expect(feasibleProductionSparse(request)).toStrictEqual(js);
    }
  });

  it("subtracts a seller's own demand without the exact quote", () => {
    const demand = indexQuoteVolumes([
      { commodity: "steel", book: "world", ownerId: "seller", unitPrice: 8, units: 2 },
      { commodity: "steel", book: "world", ownerId: "buyer", unitPrice: 7, units: 3 },
    ]);
    const supply = indexQuoteVolumes([
      { commodity: "steel", book: "world", ownerId: "own", unitPrice: 5, units: 2 },
    ]);
    const book = compileLaneQuoteBooks(demand, supply).get("steel|world");
    const exact = vi.fn(() =>
      quoteProducer({
        ...exactInput(),
        offeredUnits: 2,
        demand: [
          { maximumUnitPrice: 7, units: 3 },
          { maximumUnitPrice: 8, units: 0 },
        ],
        competitors: [{ unitPrice: 5, units: 0 }],
      })
    );
    expect(
      quoteProducerOnLaneBook({ ...exactInput(), offeredUnits: 2 }, book, "seller", 5, 2, exact)
    ).toStrictEqual(exact());
    expect(exact).toHaveBeenCalledTimes(1);
  });

  it("keeps the lowest profitable ask when no buyer can reach the floor", () => {
    const demand = indexQuoteVolumes([]);
    const supply = indexQuoteVolumes([
      { commodity: "steel", book: "world", ownerId: "own", unitPrice: 5, units: 2 },
      { commodity: "steel", book: "world", ownerId: "other", unitPrice: 3, units: 4 },
    ]);
    const input = { ...exactInput(), offeredUnits: 2, buyerTieBreak: true };
    const exact = vi.fn(() =>
      quoteProducer({
        ...input,
        competitors: quoteVolumesExcept(supply, "steel", "world", "own"),
      })
    );
    const book = compileLaneQuoteBooks(demand, supply).get("steel|world");
    expect(quoteProducerOnLaneBook(input, book, "seller", 5, 2, exact)).toStrictEqual(exact());
    expect(exact).toHaveBeenCalledTimes(1);
  });

  it("shares fallback input lists and reads the last compact store pass", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const fallback = ["supply"];
    const input: RustMarketInput = {
      turn: 4,
      accounts: [
        { id: "seller", cash: 0 },
        { id: "buyer", cash: 10 },
      ],
      offers: [
        {
          id: "supply",
          accountId: "seller",
          commodity: "food",
          book: "world",
          units: 5,
          unitPrice: 1,
        },
      ],
      orders: [
        {
          id: "first",
          accountId: "buyer",
          commodity: "food",
          book: "world",
          units: 2,
          maximumUnitPrice: 2,
          fallbackOfferIds: fallback,
        },
        {
          id: "second",
          accountId: "buyer",
          commodity: "food",
          book: "world",
          units: 2,
          maximumUnitPrice: 2,
          fallbackOfferIds: fallback,
        },
      ],
    };
    const packed = packRustMarket(input, true, new Set(["buyer"]));
    expect(packed.u32s[17]).toBe(1);
    expect(packed.u32s[19]).toBe(2);
    const prepared = prepareRustSettleProducerMarket(
      input,
      ["first", "second"],
      [],
      new Set(["buyer"])
    )!;
    try {
      prepared.settleStorePass();
      const reused = prepared.readLastFullPass({ omitReceiptFills: true, skipPrices: true });
      const rerun = prepared.settleFullPass({ omitReceiptFills: true, skipPrices: true });
      expect(reused).toStrictEqual(rerun);
      for (const fill of reused.tradeReceipt.fills)
        expect(Object.hasOwn(fill, "skipOutsideFirst") && fill.skipOutsideFirst === undefined).toBe(
          false
        );
      prepared.setOfferUnits(0, 4);
      expect(() =>
        prepared.readLastFullPass({ omitReceiptFills: true, skipPrices: true })
      ).toThrow();
    } finally {
      prepared.dispose();
    }
  });

  it.each([0, 0.5])("reuses the settled store pass with spillover share %s", (spilloverShare) => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const reuse = vi.spyOn(PreparedRustMarket.prototype, "readLastCompactPreviewPass");
    const dirtyPatch = vi.spyOn(PreparedRustMarket.prototype, "patchDirtyBuyerOrdersIfCompatible");
    const farm: ProductionPlan = {
      id: "farm",
      accountId: "farmCorp",
      stateId: "S1",
      capacityUnits: 1000,
      activeFraction: 1,
      outputMultiplier: 1,
      labourCost: 0,
      otherOperatingCost: 0,
      labourRecipientAccountId: "farmWages",
      operatingRecipientAccountId: "farmServices",
      inputs: [],
      inputStock: [],
      outputStock: [],
      outputs: [
        {
          commodity: "food",
          book: "world",
          unitsPerOutput: 1,
          policy: { kind: "manual", unitPrice: 2 },
          referenceUnitPrice: 2,
          storable: false,
        },
      ],
    };
    const store: ProductionPlan = {
      id: "store",
      accountId: "storeCorp",
      stateId: "S1",
      capacityUnits: 100,
      activeFraction: 1,
      outputMultiplier: 1,
      labourCost: 1000,
      otherOperatingCost: 0,
      labourRecipientAccountId: "hh",
      operatingRecipientAccountId: "storeServices",
      inputs: [],
      outputs: [],
      inputStock: [],
      outputStock: [],
      store: { resaleValuePerRunUnit: 100 },
    };
    const timings: StageTimings = {};
    advanceProducerEconomy(
      {
        turn: 1,
        accounts: [
          { id: "farmCorp", cash: 0 },
          { id: "farmWages", cash: 0 },
          { id: "farmServices", cash: 0 },
          { id: "storeCorp", cash: 10000 },
          { id: "storeServices", cash: 0 },
          { id: "hh", cash: 1000 },
          { id: "wide", cash: 400 },
        ],
        producers: [farm, store],
        households: [
          {
            accountId: "hh",
            stateId: "S1",
            spendFraction: 1,
            products: [{ commodity: "food", book: "world", maximumUnitPrice: 4, weight: 1 }],
          },
        ],
        residualOrders: [
          {
            id: "wide-food",
            accountId: "wide",
            commodity: "food",
            book: "world",
            units: 100,
            maximumUnitPrice: 2,
          },
        ],
        storeMarkup: 0.15,
        spilloverShare,
        maximumPlanningPasses: 1,
      },
      undefined,
      timings
    );
    expect(timings.finalClearingTrialRuns).toBeGreaterThan(1);
    expect(timings.finalClearingTrialRuns).toBeLessThanOrEqual(4);
    expect(reuse).toHaveBeenCalledOnce();
    expect(dirtyPatch).toHaveBeenCalled();
    reuse.mockRestore();
    dirtyPatch.mockRestore();
  });
});

function exactInput(): Parameters<typeof quoteProducer>[0] {
  return {
    policy: { kind: "automatic", targetMarkup: 0 },
    referenceUnitPrice: 5,
    clearingUnitPrice: 6,
    variableUnitCost: 2,
    fixedCost: 1,
    offeredUnits: 1,
    demand: [],
    competitors: [],
    demandSorted: true,
    competitorsSorted: true,
  };
}
