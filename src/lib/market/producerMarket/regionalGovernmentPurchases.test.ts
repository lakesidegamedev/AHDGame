import { describe, expect, it } from "vitest";
import { regionalGovernmentPurchases } from "./regionalGovernmentPurchases";
import { rustBinaryFillViews, type ProducerTradeReceipt } from "./producerQuotes";
import { rustBinaryReceiptOrderIndices } from "./wideEconomyRules";

const order = (
  id: string,
  accountId: string,
  book = "state:CA",
  commodity = "healthcare_services"
) => ({ id, accountId, book, commodity, units: 10, maximumUnitPrice: 1 });
const government = JSON.stringify(["US", "publicBuyer"]);
const fill = (orderId: string, units: number, spillBook?: string) => ({
  orderId,
  units,
  kind: "sale" as const,
  unitPrice: 1,
  ...(spillBook ? { spillBook } : {}),
});

describe("government healthcare purchases", () => {
  it("attributes sale fills to the seller market, including spill and wide fallback", () => {
    const receipt: ProducerTradeReceipt = {
      turn: 5,
      offers: [
        {
          id: "wide",
          accountId: "seller",
          commodity: "healthcare_services",
          book: "wide:state:NY",
          units: 10,
          unitPrice: 1,
        },
      ],
      orders: [
        { ...order("g", government), fallbackOfferIds: ["wide"] },
        order("h", JSON.stringify(["US", "households"])),
        order("other", government, "state:CA", "steel"),
      ],
      fills: [
        fill("g", 2),
        fill("g", 3, "state:NY"),
        fill("g", 4, "wide:state:NY"),
        fill("g", 5, "world"),
        fill("g", 6, "national"),
        fill("h", 100),
        fill("other", 100),
        { ...fill("g", 100), kind: "internalTransfer" },
      ],
      tradeCount: 0,
    };
    expect(regionalGovernmentPurchases(receipt)).toEqual({
      byState: { CA: 2, NY: 7 },
      unlocated: 11,
    });
  });
  it("returns unavailable for invalid units, missing linkage, or unverified wide books", () => {
    const base: ProducerTradeReceipt = {
      turn: 1,
      offers: [],
      orders: [order("g", government)],
      fills: [],
      tradeCount: 0,
    };
    expect(regionalGovernmentPurchases({ ...base, fills: [fill("missing", 1)] })).toBeNull();
    expect(regionalGovernmentPurchases({ ...base, fills: [fill("g", -1)] })).toBeNull();
    expect(regionalGovernmentPurchases({ ...base, fills: [fill("g", NaN)] })).toBeNull();
    expect(
      regionalGovernmentPurchases({ ...base, fills: [fill("g", 1, "wide:state:NY")] })
    ).toBeNull();
  });

  it("uses the last order classification for duplicate IDs in binary receipts", () => {
    const orders = [order("g", government), order("g", government, "state:NY", "steel")];
    const receipt: ProducerTradeReceipt = {
      turn: 1,
      offers: [],
      orders,
      fills: [fill("g", 2)],
      tradeCount: 1,
    };
    const none = 0xffffffff;
    rustBinaryFillViews.set(receipt.fills, {
      fillsU32: Uint32Array.of(1, 0, none, none, none, none, none, none),
      fillsF64: Float64Array.of(1, 2, NaN),
      supSetTable: [],
      books: [],
      states: [],
    });
    rustBinaryReceiptOrderIndices.set(receipt.fills, Uint32Array.of(none, 0, 1));
    expect(regionalGovernmentPurchases(receipt)).toEqual({ byState: {}, unlocated: 0 });
    orders[1].commodity = undefined as unknown as string;
    expect(regionalGovernmentPurchases(receipt)).toBeNull();
    orders.pop();
    expect(regionalGovernmentPurchases(receipt)).toEqual({ byState: { CA: 2 }, unlocated: 0 });
  });

  it("distinguishes a recorded empty turn from missing data", () => {
    expect(
      regionalGovernmentPurchases({ turn: 1, offers: [], orders: [], fills: [], tradeCount: 0 })
    ).toEqual({ byState: {}, unlocated: 0 });
  });
});
