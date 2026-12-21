import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";
import type { FundedCountryBookRow } from "./fundedBookRules";
import { fundedCountryMarketsByCommodity, worldFundedMarket } from "./fundedCountryViewRules";
import { loadScopedBookSupplyTotals, loadWorldBookTotals } from "./loadFundedCountryBooks";

describe("loadWorldBookTotals", () => {
  it("sums deduplicated first-choice demand and reconciles with worldFundedMarket", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;

    const turn766Books: FundedCountryBookRow[] = [
      // Coal with reservation + fallback double-counting (`demand` >> `requested`).
      {
        countryId: "US",
        commodity: "coal",
        supply: 381 * TURNS_PER_DAY,
        demand: 827 * TURNS_PER_DAY,
        requested: 309 * TURNS_PER_DAY,
        filled: 309 * TURNS_PER_DAY,
        imports: 0,
        exports: 20 * TURNS_PER_DAY,
      },
      // Coal with household spillover subtracted from `requested`.
      {
        countryId: "CN",
        commodity: "coal",
        supply: 120 * TURNS_PER_DAY,
        demand: 180 * TURNS_PER_DAY,
        requested: 140 * TURNS_PER_DAY,
        spilloverRequested: 15 * TURNS_PER_DAY,
        filled: 125 * TURNS_PER_DAY,
        imports: 20 * TURNS_PER_DAY,
        exports: 0,
      },
      // Explicit zero `requested` must not fall back to raw `demand`.
      {
        countryId: "DE",
        commodity: "coal",
        supply: 10 * TURNS_PER_DAY,
        demand: 50 * TURNS_PER_DAY,
        requested: 0,
        imports: 0,
        exports: 0,
      },
      // Unrelated commodity must be filtered out.
      {
        countryId: "US",
        commodity: "steel",
        supply: 999 * TURNS_PER_DAY,
        demand: 999 * TURNS_PER_DAY,
        requested: 999 * TURNS_PER_DAY,
        imports: 0,
        exports: 0,
      },
    ];

    // Older turn written before `requested` existed falls back to `demand`.
    const turn765Books: FundedCountryBookRow[] = [
      {
        countryId: "US",
        commodity: "coal",
        supply: 200 * TURNS_PER_DAY,
        demand: 160 * TURNS_PER_DAY,
        spilloverRequested: 10 * TURNS_PER_DAY,
        imports: 0,
        exports: 0,
      },
    ];

    memory.seed("producerMarketOutcomes", [
      { _id: "epoch1:765", turn: 765, books: turn765Books },
      { _id: "epoch1:766", turn: 766, books: turn766Books },
    ]);

    const totals = await loadWorldBookTotals(db, {
      commodities: ["coal"],
      fromTurn: 765,
      toTurn: 766,
      worldEpochId: "epoch1",
    });

    const coal766Markets = fundedCountryMarketsByCommodity(turn766Books).get("coal")!;
    const expected766 = worldFundedMarket(coal766Markets);
    const coal765Markets = fundedCountryMarketsByCommodity(turn765Books).get("coal")!;
    const expected765 = worldFundedMarket(coal765Markets);

    expect(totals.get("coal:766")).toEqual({
      supply: expected766.supply,
      demand: expected766.demand,
    });
    expect(totals.get("coal:766")).toEqual({
      supply: 511 * TURNS_PER_DAY,
      demand: 434 * TURNS_PER_DAY,
    });
    expect(totals.get("coal:765")).toEqual({
      supply: expected765.supply,
      demand: expected765.demand,
    });
    expect(totals.get("coal:765")).toEqual({
      supply: 200 * TURNS_PER_DAY,
      demand: 150 * TURNS_PER_DAY,
    });
    expect(totals.has("steel:766")).toBe(false);
  });
});

describe("loadScopedBookSupplyTotals", () => {
  it("loads global and country-scoped total and corporate supply", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;

    const books: FundedCountryBookRow[] = [
      {
        countryId: "US",
        commodity: "iron",
        supply: 1000 * TURNS_PER_DAY,
        demand: 800 * TURNS_PER_DAY,
        imports: 0,
        exports: 0,
        supplyBy: { company: 200 * TURNS_PER_DAY, wideEconomy: 800 * TURNS_PER_DAY },
      },
      {
        countryId: "DE",
        commodity: "iron",
        supply: 500 * TURNS_PER_DAY,
        demand: 400 * TURNS_PER_DAY,
        imports: 0,
        exports: 0,
        supplyBy: { company: 100 * TURNS_PER_DAY, wideEconomy: 400 * TURNS_PER_DAY },
      },
    ];
    const unattributedBooks: FundedCountryBookRow[] = [
      {
        countryId: "US",
        commodity: "iron",
        supply: 900 * TURNS_PER_DAY,
        demand: 700 * TURNS_PER_DAY,
        imports: 0,
        exports: 0,
      },
    ];

    memory.seed("producerMarketOutcomes", [
      { _id: "epoch1:100", turn: 100, books: unattributedBooks },
      { _id: "epoch1:101", turn: 101, books },
    ]);

    const globalTotals = await loadScopedBookSupplyTotals(db, {
      commodities: ["iron"],
      turns: [100, 101],
      countryId: null,
      worldEpochId: "epoch1",
    });
    expect(globalTotals.get("iron:100")).toEqual({
      supply: 900 * TURNS_PER_DAY,
      corporateSupply: null,
    });
    expect(globalTotals.get("iron:101")).toEqual({
      supply: 1500 * TURNS_PER_DAY,
      corporateSupply: 300 * TURNS_PER_DAY,
    });

    const usTotals = await loadScopedBookSupplyTotals(db, {
      commodities: ["iron"],
      turns: [100, 101],
      countryId: "US",
      worldEpochId: "epoch1",
    });
    expect(usTotals.get("iron:100")).toEqual({
      supply: 900 * TURNS_PER_DAY,
      corporateSupply: null,
    });
    expect(usTotals.get("iron:101")).toEqual({
      supply: 1000 * TURNS_PER_DAY,
      corporateSupply: 200 * TURNS_PER_DAY,
    });
  });
});
