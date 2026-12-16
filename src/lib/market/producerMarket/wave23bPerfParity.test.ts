import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareRustSettleProducerMarket } from "./rustPreparedMarket";
import { runRustSettleProducerMarket, type RustMarketInput } from "./rustBridge";
import { summarizeProducerTradeFlows } from "./tradeFlowSummary";
import { landedPriceGate, importTariffKey } from "./tariffRules";
import {
  OFFER_MISS_PRIORITY,
  OFFER_MISS_RANK,
  indexedMissRank,
  offerMissReason,
  type UnfilledDemand,
  type UnsoldSupplyRow,
} from "./rules/unfilledReasons";

afterEach(() => vi.unstubAllEnvs());

const offers: RustMarketInput["offers"] = [
  {
    id: "ca-east",
    accountId: "seller-ca",
    commodity: "steel",
    book: "world",
    units: 7,
    unitPrice: 1.25,
    countryId: "CA",
    stateId: "ON",
  },
  {
    id: "us-east",
    accountId: "seller-us",
    commodity: "steel",
    book: "world",
    units: 5,
    unitPrice: 1.25,
    countryId: "US",
    stateId: "NY",
  },
  {
    id: "us-west",
    accountId: "seller-us",
    commodity: "steel",
    book: "world",
    units: 4,
    unitPrice: 1.25,
    countryId: "US",
    stateId: "CA",
  },
];

const accounts: RustMarketInput["accounts"] = [
  { id: "seller-ca", cash: 0 },
  { id: "seller-us", cash: 0 },
  { id: "buyer-ca", cash: 100 },
  { id: "buyer-us", cash: 100 },
];

function summaryPair(input: RustMarketInput) {
  vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
  const prepared = prepareRustSettleProducerMarket(input);
  expect(prepared).not.toBeNull();
  let completed = false;
  try {
    prepared!.settlePlanningPass();
    const result = prepared!.settleFullPass();
    const rust = summarizeProducerTradeFlows(result.tradeReceipt);
    const js = summarizeProducerTradeFlows({ ...result.tradeReceipt });
    expect(rust).toStrictEqual(js);
    const bits = (value: number) => {
      const buffer = new ArrayBuffer(8);
      const view = new DataView(buffer);
      view.setFloat64(0, value);
      return view.getBigUint64(0);
    };
    const numbers = (summary: typeof rust) => [
      ...[...summary.soldToByOffer.values()].flatMap((row) => Object.values(row)),
      ...summary.crossBorderSales.map((row) => row.amount),
      ...summary.saleAmountByOrderId.map((row) => row.amount),
      ...[...summary.realisedSupplierPrices.values()].flatMap((row) => [...row.values()]),
    ];
    expect(numbers(rust).map(bits)).toEqual(numbers(js).map(bits));
    expect(result).toStrictEqual(runRustSettleProducerMarket(input));
    completed = true;
    return { rust, receipt: result.tradeReceipt };
  } finally {
    if (completed) prepared!.dispose();
  }
}

describe("Wave 23B producer market parity", () => {
  it("keeps pooled sale and cross-border summary numbers bit exact", () => {
    const input: RustMarketInput = {
      turn: 8,
      accounts,
      offers,
      orders: [
        {
          id: "pool-ca",
          accountId: "buyer-ca",
          commodity: "steel",
          book: "world",
          units: 4.25,
          maximumUnitPrice: 2,
          countryId: "CA",
        },
        {
          id: "pool-us",
          accountId: "buyer-us",
          commodity: "steel",
          book: "world",
          units: 2.75,
          maximumUnitPrice: 2,
          countryId: "US",
        },
      ],
    };
    const { rust } = summaryPair(input);
    expect(rust.crossBorderSales.length).toBeGreaterThan(0);
    expect(rust.saleAmountByOrderId).toHaveLength(2);
  });

  it("keeps named suppliers, eligibility and fallback summaries bit exact", () => {
    const input: RustMarketInput = {
      turn: 9,
      accounts,
      offers,
      orders: [
        {
          id: "named",
          accountId: "buyer-us",
          commodity: "steel",
          book: "world",
          units: 2,
          maximumUnitPrice: 2,
          supplierOfferId: "ca-east",
          countryId: "US",
        },
        {
          id: "eligible",
          accountId: "buyer-ca",
          commodity: "steel",
          book: "world",
          units: 3,
          maximumUnitPrice: 2,
          eligibleOfferIds: ["ca-east", "us-east"],
          countryId: "CA",
          fairShare: true,
        },
        {
          id: "eligible-2",
          accountId: "buyer-us",
          commodity: "steel",
          book: "world",
          units: 2,
          maximumUnitPrice: 2,
          eligibleOfferIds: ["ca-east", "us-east"],
          countryId: "US",
          fairShare: true,
        },
        {
          id: "fallback",
          accountId: "buyer-us",
          commodity: "steel",
          book: "world",
          units: 12,
          maximumUnitPrice: 2,
          eligibleOfferIds: ["us-west"],
          fallbackOfferIds: ["ca-east"],
          countryId: "US",
        },
      ],
    };
    const { receipt } = summaryPair(input);
    expect(receipt.fills.some((fill) => fill.supplierOfferIds?.length)).toBe(true);
    expect(receipt.fills.some((fill) => fill.spillBook)).toBe(true);
  });

  it("keeps prepared fair-share and spill settlement equal to a fresh Rust run", () => {
    const input: RustMarketInput = {
      turn: 10,
      accounts,
      offers,
      orders: [
        {
          id: "fair-a",
          accountId: "buyer-ca",
          commodity: "steel",
          book: "world",
          units: 5,
          maximumUnitPrice: 2,
          fairShare: true,
          countryId: "CA",
        },
        {
          id: "fair-b",
          accountId: "buyer-us",
          commodity: "steel",
          book: "world",
          units: 5,
          maximumUnitPrice: 2,
          fairShare: true,
          countryId: "US",
        },
      ],
    };
    summaryPair(input);
    const spilled = summaryPair({
      turn: 14,
      accounts,
      offers: [
        ...offers,
        {
          id: "ca-neighbor",
          accountId: "seller-ca",
          commodity: "steel",
          book: "neighbor",
          units: 4,
          unitPrice: 0.8,
          countryId: "CA",
        },
      ],
      orders: [
        {
          id: "spill",
          accountId: "buyer-ca",
          commodity: "steel",
          book: "world",
          units: 3,
          maximumUnitPrice: 1,
          countryId: "CA",
          spillBooks: ["neighbor"],
        },
      ],
    });
    expect(spilled.receipt.fills.some((fill) => fill.spillBook === "neighbor")).toBe(true);
  });

  it("keeps fair-share demand-curve cohorts bit exact", () => {
    summaryPair({
      turn: 15,
      accounts,
      offers,
      orders: [
        {
          id: "curve-ca",
          accountId: "buyer-ca",
          commodity: "steel",
          book: "world",
          units: 5,
          maximumUnitPrice: 2,
          fairShare: true,
          eligibleOfferIds: ["ca-east", "us-east"],
          countryId: "CA",
        },
        {
          id: "curve-us",
          accountId: "buyer-us",
          commodity: "steel",
          book: "world",
          units: 5,
          maximumUnitPrice: 2,
          fairShare: true,
          eligibleOfferIds: ["ca-east", "us-west"],
          countryId: "US",
        },
      ],
      demandCurve: {
        priceSensitivity: 1,
        preferenceByAccount: { "seller-ca": 1.1, "seller-us": 0.8 },
      },
    });
  });

  it("keeps home-country and seller-state receipts bit exact", () => {
    const home = summaryPair({
      turn: 11,
      accounts,
      offers,
      orders: [
        {
          id: "home",
          accountId: "buyer-us",
          commodity: "steel",
          book: "world",
          units: 7,
          maximumUnitPrice: 2,
          countryId: "US",
          homeCountryFirst: true,
        },
      ],
    });
    expect(home.receipt.fills.some((fill) => fill.homeCountry)).toBe(true);
    const freight = summaryPair({
      turn: 12,
      accounts,
      offers: [
        {
          id: "freight-on",
          accountId: "seller-ca",
          commodity: "freight",
          book: "world",
          units: 5,
          unitPrice: 1.25,
          countryId: "CA",
          stateId: "ON",
        },
        {
          id: "freight-ny",
          accountId: "seller-us",
          commodity: "freight",
          book: "world",
          units: 5,
          unitPrice: 1.25,
          countryId: "US",
          stateId: "NY",
        },
      ],
      orders: [
        {
          id: "state-freight",
          accountId: "buyer-us",
          commodity: "freight",
          book: "world",
          units: 3,
          maximumUnitPrice: 2,
          countryId: "US",
          stateId: "NY",
        },
      ],
    });
    expect(freight.receipt.fills.some((fill) => fill.sellerState === "NY")).toBe(true);
  });

  it("keeps whole-unit reservation refunds bit exact", () => {
    const { receipt } = summaryPair({
      turn: 13,
      accounts,
      offers,
      orders: [
        {
          id: "whole",
          accountId: "buyer-us",
          commodity: "steel",
          book: "world",
          units: 2.5,
          maximumUnitPrice: 2,
          countryId: "US",
          wholeUnits: true,
        },
      ],
    });
    expect(receipt.fills.some((fill) => fill.reservedUnits != null)).toBe(true);
  });

  it("shares equivalent landed-price exclusions across limit values", () => {
    const gate = landedPriceGate(offers, { [importTariffKey("steel", "US", "CA")]: 0.3 });
    const base: RustMarketInput["orders"][number] = {
      id: "limit-a",
      accountId: "buyer-ca",
      commodity: "steel",
      book: "world",
      units: 1,
      maximumUnitPrice: 1.3,
      countryId: "CA",
    };
    const [a, b] = gate([base, { ...base, id: "limit-b", maximumUnitPrice: 1.4 }]);
    expect(a.eligibleOfferIds).toBe(b.eligibleOfferIds);
  });

  it("keeps indexed input miss lookups equal to a row scan", () => {
    const rows: UnsoldSupplyRow[] = [
      { id: "a", unitPrice: 1, units: 4 },
      { id: "b", unitPrice: 1.25, units: 1e-12 },
      { id: "c", unitPrice: 1.5, units: 3 },
      { id: "d", unitPrice: 2, units: 2 },
    ];
    const eligible = new Set(["a", "c"]);
    const cache = new Map();
    for (const limit of [0.9, 1, 1.3, 1.6, 2.1])
      for (const demandLimit of [1, 1.4, 2])
        for (const spendLeft of [0, 1, 100]) {
          const demand: UnfilledDemand = {
            missingUnits: 4,
            maximumUnitPrice: demandLimit,
            eligible,
            spendLeft,
          };
          let scanned = OFFER_MISS_PRIORITY.length;
          for (const row of rows) {
            if (row.unitPrice > limit) {
              scanned = Math.min(scanned, OFFER_MISS_RANK.price_above_limit);
              break;
            }
            if (row.units <= 1e-9) continue;
            const reason = offerMissReason(demand, row);
            if (reason) scanned = Math.min(scanned, OFFER_MISS_RANK[reason]);
          }
          expect(indexedMissRank(rows, demand, limit, 1e-9, cache)).toBe(scanned);
        }
  });
});
