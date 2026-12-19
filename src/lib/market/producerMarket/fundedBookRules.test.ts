import { describe, expect, it } from "vitest";
import type { CountryId } from "@/lib/constants/countries";
import type { CommodityType } from "@/lib/constants/commodities";
import {
  fundedBookFirstChoiceDemand,
  fundedReachableBooks,
  selectFundedReachableBooks,
  sortFundedCountryBookRows,
  type FundedCountryBookRow,
} from "./fundedBookRules";
import { fundedCountryMarket, fundedReachableBookEntries } from "./fundedCountryViewRules";

const countries = ["US", "UK"] as CountryId[];
const commodities = ["natural_gas", "food"] as CommodityType[];

const row = (over: Partial<FundedCountryBookRow> = {}): FundedCountryBookRow => ({
  countryId: "US",
  commodity: "natural_gas",
  supply: 0,
  demand: 0,
  imports: 0,
  exports: 0,
  ...over,
});

describe("funded reachable books", () => {
  it("uses ordered units as demand and net imports the same way the clearing book does", () => {
    const books = fundedReachableBooks(
      [
        row({ supply: 100, demand: 200, imports: 50 }),
        row({ countryId: "UK", supply: 0, demand: 40, exports: 0 }),
      ],
      countries,
      commodities
    );
    expect(books.get("US")!.get("natural_gas")).toMatchObject({
      supply: 100,
      demand: 150,
      domesticDemand: 200,
      imports: 50,
      exports: 0,
      blockedSupply: 0,
      untradedSupply: 0,
      unmetForeignDemand: 0,
    });
    expect(books.get("UK")!.get("natural_gas")).toMatchObject({
      supply: 0,
      demand: 40,
      domesticDemand: 40,
    });
  });

  it("drops countries and commodities the price phase does not trade", () => {
    const books = fundedReachableBooks(
      [
        row({ countryId: "ZZ", supply: 10, demand: 10 }),
        row({ commodity: "unobtanium", supply: 10, demand: 10 }),
        row({ supply: 5, demand: 5 }),
      ],
      countries,
      commodities
    );
    expect(books.get("US")!.size).toBe(1);
    expect(books.get("UK")!.size).toBe(0);
    expect(books.get("ZZ" as CountryId)).toBeUndefined();
  });

  it("omits a book with no funded activity and sanitises non-finite units", () => {
    const books = fundedReachableBooks(
      [
        row({ supply: Number.NaN, demand: -5, imports: Number.POSITIVE_INFINITY }),
        row({ commodity: "food", supply: 0, demand: 0 }),
      ],
      countries,
      commodities
    );
    expect(books.get("US")!.has("natural_gas")).toBe(false);
    expect(books.get("US")!.has("food")).toBe(false);
  });

  it("reports exports as reachable demand, matching reachableDemandUnits", () => {
    const books = fundedReachableBooks(
      [row({ supply: 300, demand: 100, exports: 120, imports: 0 })],
      countries,
      commodities
    );
    expect(books.get("US")!.get("natural_gas")).toMatchObject({ demand: 220, domesticDemand: 100 });
  });

  it("excludes spilloverRequested from reachable and domestic demand", () => {
    const books = fundedReachableBooks(
      [row({ commodity: "food", supply: 100, demand: 180, spilloverRequested: 80 })],
      countries,
      commodities
    );
    expect(books.get("US")!.get("food")).toMatchObject({ demand: 100, domesticDemand: 100 });
  });

  it("uses deduplicated requested over raw demand so reservation fallback legs match the country view", () => {
    const usRow = row({
      commodity: "natural_gas",
      supply: 380,
      demand: 827,
      requested: 320,
      spilloverRequested: 11,
      imports: 20,
      exports: 50,
    });
    const books = fundedReachableBooks([usRow], countries, commodities);
    const reachable = books.get("US")!.get("natural_gas")!;
    const view = fundedReachableBookEntries({ US: fundedCountryMarket(usRow) }).US!;

    expect(fundedBookFirstChoiceDemand(usRow)).toBe(309);
    expect(reachable.domesticDemand).toBe(309);
    expect(reachable.demand).toBe(339);
    expect(reachable).toEqual(view);
    expect(fundedBookFirstChoiceDemand(row({ demand: 90, requested: 0 }))).toBe(0);
  });

  it("keeps the modelled book until the stage is on and the funded market published rows", () => {
    const modelled = fundedReachableBooks(
      [row({ supply: 10, demand: 90 })],
      countries,
      commodities
    );
    const funded = [row({ supply: 50, demand: 60 })];
    const base = { countries, commodities, modelled };
    expect(selectFundedReachableBooks({ ...base, stage: 0, rows: funded })).toBe(modelled);
    expect(selectFundedReachableBooks({ ...base, stage: undefined, rows: funded })).toBe(modelled);
    expect(selectFundedReachableBooks({ ...base, stage: 1, rows: [] })).toBe(modelled);
    expect(selectFundedReachableBooks({ ...base, stage: 1, rows: undefined })).toBe(modelled);
    expect(selectFundedReachableBooks({ ...base, stage: 1, rows: funded })).not.toBe(modelled);
  });

  it("sorts rows deterministically by commodity then country", () => {
    const rows = [
      row({ countryId: "UK", commodity: "food" }),
      row({ countryId: "US", commodity: "natural_gas" }),
      row({ countryId: "US", commodity: "food" }),
    ];
    expect(sortFundedCountryBookRows(rows).map((r) => `${r.commodity}:${r.countryId}`)).toEqual([
      "food:UK",
      "food:US",
      "natural_gas:US",
    ]);
  });
});
