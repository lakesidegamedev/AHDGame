import { describe, expect, it, vi } from "vitest";
import {
  compileLaneQuoteBooks,
  laneDemandExcept,
  quoteProducerOnLaneBook,
  quoteProducersOnLaneBooks,
} from "./laneQuoteBook";
import { quoteProducer } from "./producerQuotes";
import { indexQuoteVolumes, quoteVolumesExcept } from "./productionPlan";

const lane = { commodity: "steel", book: "world" };
const laneKey = "steel|world";
const level = (ownerId: string, unitPrice: number, units: number) => ({
  ...lane,
  ownerId,
  unitPrice,
  units,
});
type Level = ReturnType<typeof level>;

const opening = {
  policy: { kind: "automatic" as const, targetMarkup: 0 },
  referenceUnitPrice: 10,
  variableUnitCost: 0,
  fixedCost: 2,
  offeredUnits: 1.25,
  demand: [],
  competitors: [],
  demandSorted: true,
  competitorsSorted: true,
};

function market(bids: Level[], asks: Level[]) {
  const demand = indexQuoteVolumes(bids);
  const supply = indexQuoteVolumes(asks);
  const book = compileLaneQuoteBooks(demand, supply).get(laneKey)!;
  const exactQuote = (seller: string, own: Level, input: Parameters<typeof quoteProducer>[0]) =>
    quoteProducer({
      ...input,
      demand: quoteVolumesExcept(demand, lane.commodity, lane.book, seller).map((bid) => ({
        units: bid.units,
        maximumUnitPrice: bid.unitPrice,
      })),
      competitors: supply.get(laneKey)!.sortedPrices.map((unitPrice) => ({
        unitPrice,
        units: Math.max(
          0,
          supply.get(laneKey)!.levels.get(unitPrice)! -
            (unitPrice === own.unitPrice ? own.units : 0)
        ),
      })),
    });
  return { book, exactQuote };
}

describe("compiled lane quotes in price-only mode", () => {
  it("keeps seller scores aligned across early returns, close bids and missing native rows", () => {
    const own = level("seller", 10, 1.25);
    const { book, exactQuote } = market(
      [level("buyer", 10, 2), level("second", 8, 1)],
      [own, level("other", 10, 0.125)]
    );
    const make = (bid: number, priceOnly: boolean) => {
      const input = { ...opening, referenceUnitPrice: bid, priceOnly, buyerTieBreak: true };
      return {
        input,
        book,
        sellerAccountId: "seller",
        ownPrice: own.unitPrice,
        ownUnits: own.units,
        exact: () => exactQuote("seller", own, input),
      };
    };
    const first = make(10, true);
    const requests = [
      { ...first, book: undefined },
      first,
      make(9, false),
      { ...first, input: { ...first.input, offeredUnits: 0 } },
      make(7, true),
    ];
    const expected = requests.map(({ input, book, sellerAccountId, ownPrice, ownUnits, exact }) =>
      quoteProducerOnLaneBook(input, book, sellerAccountId, ownPrice, ownUnits, exact)
    );
    const batch = quoteProducersOnLaneBooks(requests, (_candidates, _demand, jobs) => {
      expect(jobs).toHaveLength(3 * 11);
      // Mark the first price as close, then fall back to JS for a nonfinite
      // second score and a missing third score.
      const q = expected[1];
      return new Float64Array([
        q.unitPrice,
        q.expectedSoldUnits,
        q.expectedProfit,
        -Infinity,
        1,
        q.unitPrice,
        q.expectedSoldUnits,
        q.expectedProfit,
        1,
        0,
        0,
        NaN,
        0,
        0,
        0,
        0,
        0,
        0,
      ]);
    });
    expect(batch).toStrictEqual(expected);
  });

  it("keeps the selected price without rebuilding fractional supply estimates", () => {
    const own = level("seller", 10, 1.25);
    const asks = [own, ...Array.from({ length: 1_000 }, (_, i) => level("other", 20 + i, 0.1))];
    const { book, exactQuote } = market([level("buyer", 10, 100)], asks);
    const exact = vi.fn(() => exactQuote("seller", own, { ...opening, buyerTieBreak: true }));
    let supplyReads = 0;
    book.supplyVolumes = new Proxy(book.supplyVolumes, {
      get(target, key) {
        supplyReads++;
        return Reflect.get(target, key, target);
      },
    });
    for (const buyerTieBreak of [false, true]) {
      const input = { ...opening, buyerTieBreak };
      const full = quoteProducerOnLaneBook(input, book, "seller", own.unitPrice, own.units, exact);
      expect(full.unitPrice).toBe(10);
      // Full quotes also reuse compiled prefixes instead of scanning fractional supply.
      expect(supplyReads).toBeLessThan(12);
      expect(full).toStrictEqual(exactQuote("seller", own, input));
      supplyReads = 0;
      const price = quoteProducerOnLaneBook(
        { ...input, priceOnly: true },
        book,
        "seller",
        own.unitPrice,
        own.units,
        exact
      );
      expect(price.unitPrice).toBe(full.unitPrice);
      expect(price.breakEvenUnitPrice).toBe(full.breakEvenUnitPrice);
      expect(supplyReads).toBeLessThan(12);
      supplyReads = 0;
    }
    expect(exact).not.toHaveBeenCalled();
  });

  it("resolves zero-sale ties at the floor with or without reachable demand", () => {
    const own = level("seller", 2, 1.25);
    const asks = [own, level("cheap", 1, 4.25), level("other", 8, 0.1)];
    for (const bids of [[], [level("buyer", 2.5, 1)], [level("buyer", 10, 4.25)]]) {
      const { book, exactQuote } = market(bids, asks);
      for (const fixedCost of [0, 2]) {
        const input = { ...opening, variableUnitCost: 3, fixedCost, buyerTieBreak: true };
        const exact = vi.fn(() => exactQuote("seller", own, input));
        const full = quoteProducerOnLaneBook(
          input,
          book,
          "seller",
          own.unitPrice,
          own.units,
          exact
        );
        exact.mockClear();
        const price = quoteProducerOnLaneBook(
          { ...input, priceOnly: true },
          book,
          "seller",
          own.unitPrice,
          own.units,
          exact
        );
        expect(price).toStrictEqual(full);
        expect(price.unitPrice).toBe(3);
        expect(price.expectedSoldUnits).toBe(0);
        expect(exact).not.toHaveBeenCalled();
      }
    }
  });

  it("keeps the ceiling ask when offeredUnits is zero or zero-floor demand has no paying bids", () => {
    const own = level("seller", 10, 0);
    const asks = [own, level("other", 4, 2)];
    for (const bids of [[], [level("zero-bid", 0, 5)], [level("buyer", 10, 5)]]) {
      const { book, exactQuote } = market(bids, asks);
      for (const variableUnitCost of [0, 3]) {
        const input = {
          ...opening,
          offeredUnits: 0,
          variableUnitCost,
          costFloorUnitCost: 0,
          buyerTieBreak: true,
        };
        const exact = vi.fn(() => exactQuote("seller", own, input));
        const full = quoteProducerOnLaneBook(
          input,
          book,
          "seller",
          own.unitPrice,
          own.units,
          exact
        );
        const price = quoteProducerOnLaneBook(
          { ...input, priceOnly: true },
          book,
          "seller",
          own.unitPrice,
          own.units,
          exact
        );
        expect(full).toStrictEqual(exactQuote("seller", own, input));
        expect(price).toStrictEqual(full);
        expect(price.unitPrice).toBe(10);
        expect(price.breakEvenUnitPrice).toBeNull();
        expect(exact).not.toHaveBeenCalled();
      }
    }

    const active = level("seller", 10, 1.25);
    for (const bids of [[], [level("zero-bid", 0, 5)]]) {
      const { book, exactQuote } = market(bids, [active, level("other", 4, 2)]);
      const input = {
        ...opening,
        offeredUnits: active.units,
        variableUnitCost: 0,
        costFloorUnitCost: 0,
        buyerTieBreak: true,
      };
      const exact = vi.fn(() => exactQuote("seller", active, input));
      const full = quoteProducerOnLaneBook(
        input,
        book,
        "seller",
        active.unitPrice,
        active.units,
        exact
      );
      const price = quoteProducerOnLaneBook(
        { ...input, priceOnly: true },
        book,
        "seller",
        active.unitPrice,
        active.units,
        exact
      );
      expect(full).toStrictEqual(exactQuote("seller", active, input));
      expect(price).toStrictEqual(full);
      expect(price.unitPrice).toBe(10);
      expect(exact).not.toHaveBeenCalled();
    }
  });

  it("uses the exact prefix when cancellation can conceal sales", () => {
    const own = level("seller", 1, 2 ** 53);
    const { book, exactQuote } = market(
      [level("buyer", 1_000, 1.75)],
      [own, level("cheap", 2, 1.5)]
    );
    const input = {
      ...opening,
      offeredUnits: own.units,
      referenceUnitPrice: 1_000,
      variableUnitCost: 3,
      buyerTieBreak: true,
    };
    const exact = vi.fn(() => exactQuote("seller", own, input));
    const full = quoteProducerOnLaneBook(input, book, "seller", own.unitPrice, own.units, exact);
    expect(full.unitPrice).toBe(1_000);
    expect(full.expectedSoldUnits).toBe(0.25);
    expect(full).toStrictEqual(exactQuote("seller", own, input));
    const price = quoteProducerOnLaneBook(
      { ...input, priceOnly: true },
      book,
      "seller",
      own.unitPrice,
      own.units,
      exact
    );
    expect(price.unitPrice).toBe(full.unitPrice);
    expect(exact).not.toHaveBeenCalled();
  });

  it("keeps the buyer tie-break exact on either side of the profit boundary", () => {
    const own = level("seller", 10, 1.25);
    for (const bid of [9.9 - 8 * Number.EPSILON, 9.9, 9.9 + 8 * Number.EPSILON]) {
      const { book, exactQuote } = market(
        [level("buyer", 10, own.units), level("more-buyers", bid, 1)],
        [own]
      );
      const input = { ...opening, fixedCost: 0, buyerTieBreak: true };
      const exact = vi.fn(() => exactQuote("seller", own, input));
      for (const priceOnly of [true, false]) {
        const quote = quoteProducerOnLaneBook(
          { ...input, priceOnly },
          book,
          "seller",
          own.unitPrice,
          own.units,
          exact
        );
        expect(quote).toStrictEqual(exactQuote("seller", own, input));
        expect(quote.unitPrice).toBe(bid < 9.9 ? 10 : bid);
      }
      expect(exact).not.toHaveBeenCalled();
    }
  });

  it("breaks exact profit ties using the lower candidate with fractional supply", () => {
    const own = level("seller", 10, 1.25);
    const { book, exactQuote } = market(
      [level("buyer", 10, 1.125), level("more-buyers", 8, 0.25)],
      [own, level("other", 10, 0.15625)]
    );
    const input = { ...opening, fixedCost: 0, priceOnly: true };
    const exact = vi.fn(() => exactQuote("seller", own, input));
    const quote = quoteProducerOnLaneBook(input, book, "seller", own.unitPrice, own.units, exact);
    expect(quote).toStrictEqual(exactQuote("seller", own, input));
    expect(quote.unitPrice).toBe(8);
    expect(exact).not.toHaveBeenCalled();
  });

  it("keeps the signed-zero endpoint selected by the full quote", () => {
    const own = level("seller", 1, 0.25);
    const { book, exactQuote } = market([], [own]);
    const input = {
      ...opening,
      referenceUnitPrice: -0,
      offeredUnits: own.units,
      buyerTieBreak: true,
    };
    const exact = () => exactQuote("seller", own, input);
    expect(
      quoteProducerOnLaneBook(input, book, "seller", own.unitPrice, own.units, exact).unitPrice
    ).toBe(-0);
    expect(
      quoteProducerOnLaneBook(
        { ...input, priceOnly: true },
        book,
        "seller",
        own.unitPrice,
        own.units,
        exact
      ).unitPrice
    ).toBe(-0);
  });

  it("excludes the seller at scattered and shared prices without changing the book", () => {
    const bids = [
      level("seller", 8, 0.25),
      level("seller", 11, 1),
      level("seller", 4, 3),
      level("other", 8, 0.5),
      level("other", 5, 0.125),
      level("seller", 8, 0.25),
    ];
    const { book } = market(bids, [level("seller", 6, 1)]);
    const seller = laneDemandExcept(book, "seller");
    expect(seller.demandAfter).toEqual(new Float64Array([0.625, 0.625, 0.5, 0, 0]));
    expect(seller.maxPositiveDemandPrice).toBe(8);
    expect(laneDemandExcept(book, "other").demandAfter).toEqual(
      new Float64Array([4.5, 1.5, 1.5, 1, 0])
    );
    expect(book.demandVolumes).toEqual(new Float64Array([3, 0.125, 1, 1]));
  });

  it("caches each seller's external-demand suffix and highest bid per book", () => {
    const asks = [level("seller", 6, 1.25), level("seller", 7, 0.75)];
    const bids = [level("seller", 10, 3), level("other", 8, 0.5), level("buyer", 7, 2)];
    const { book } = market(bids, asks);
    const seller = laneDemandExcept(book, "seller");
    expect(seller.demandAfter).toEqual(new Float64Array([2.5, 0.5, 0, 0]));
    expect(seller.maxPositiveDemandPrice).toBe(8);
    expect(laneDemandExcept(book, "seller")).toBe(seller);
    expect(laneDemandExcept(book, "other").maxPositiveDemandPrice).toBe(10);
    expect(laneDemandExcept(book, "unknown").demandAfter).toBe(book.demandAfter);
    expect(laneDemandExcept(market(bids, asks).book, "seller")).not.toBe(seller);
  });

  it("matches full quotes for seeded multi-plant books across floors, ties and fractional levels", () => {
    let seed = 0xdecafbad;
    const pick = <T>(values: readonly T[]): T => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return values[Math.floor((seed / 2 ** 32) * values.length)];
    };
    const prices = [0, 2, 3, 5 - Number.EPSILON * 4, 5, 5 + Number.EPSILON * 4, 7, 9, 10];
    const volumes = [0, 0.1, 1 / 3, 0.75, 1, 1.25, 2, 5, 10];
    for (let trial = 0; trial < 400; trial++) {
      const plants = Array.from({ length: 3 }, () => level("seller", pick(prices), pick(volumes)));
      const others = Array.from({ length: 8 }, () => level("other", pick(prices), pick(volumes)));
      const bids = Array.from({ length: 12 }, (_, i) =>
        level(i % 3 === 0 ? "seller" : "buyer", pick(prices), pick(volumes))
      );
      const { book, exactQuote } = market(bids, [...plants, ...others]);
      for (const own of plants) {
        const input = {
          ...opening,
          policy: { kind: "automatic" as const, targetMarkup: pick([-1, -0.2, 0, 0.05, 0.2]) },
          referenceUnitPrice: pick(prices),
          clearingUnitPrice: pick(prices),
          postureAnchorUnitPrice: pick(prices),
          variableUnitCost: pick([0, 2, 5, 8]),
          ...(pick([true, false]) ? { costFloorUnitCost: pick([0, 1, 4, 9]) } : {}),
          fixedCost: pick([0, 1e-14, 2, 100]),
          offeredUnits: own.units,
          soldNothingLastTurn: pick([true, false]),
          lowSellThroughLastTurn: pick([true, false]),
        };
        for (const buyerTieBreak of [false, true]) {
          for (const competitorsMatch of [false, true]) {
            const options = { ...input, buyerTieBreak, competitorsMatch };
            const exact = () => exactQuote("seller", own, options);
            const full = quoteProducerOnLaneBook(
              options,
              book,
              "seller",
              own.unitPrice,
              own.units,
              exact
            );
            const price = quoteProducerOnLaneBook(
              { ...options, priceOnly: true },
              book,
              "seller",
              own.unitPrice,
              own.units,
              exact
            );
            expect(price.unitPrice, `trial ${trial}`).toBe(full.unitPrice);
            expect(price.breakEvenUnitPrice).toBe(full.breakEvenUnitPrice);
          }
        }
      }
    }
  });
});
