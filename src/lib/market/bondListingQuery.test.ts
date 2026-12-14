import { describe, expect, it } from "vitest";
import type { BondListing } from "@/app/country/[code]/stockmarket/types";
import {
  BOND_LISTING_MAX_PAGE_SIZE,
  BOND_LISTING_PAGE_SIZE,
  countBondListings,
  parseBondListingQuery,
  queryBondListings,
} from "./bondListingQuery";

function bond(over: Partial<BondListing> & Pick<BondListing, "_id">): BondListing {
  return {
    issuerType: "corporation",
    countryId: "US",
    currencyCode: "USD",
    corporationId: "corp-1",
    corporationName: "Acme Holdings",
    pricePerUnit: 100,
    couponRate: 5,
    maturityLabel: "10 Year",
    maturityTurns: 480,
    turnsRemaining: 120,
    marketPrice: 1,
    totalIssued: 1_000_000,
    publicFloat: 500,
    totalUnits: 1000,
    totalUnitsHeld: 500,
    defaulted: false,
    holders: 3,
    yieldToMaturity: 5.5,
    sovereignRisk: null,
    ...over,
  };
}

describe("parseBondListingQuery", () => {
  it("falls back to the tab defaults", () => {
    expect(parseBondListingQuery(new URLSearchParams(""))).toEqual({
      type: "all",
      includeDefaulted: false,
      availableOnly: false,
      search: "",
      sort: "yield",
      sortDir: "desc",
      page: 1,
      pageSize: BOND_LISTING_PAGE_SIZE,
    });
  });

  it("reads the tab, sort and paging arguments", () => {
    const query = parseBondListingQuery(
      new URLSearchParams(
        "type=sovereign&includeDefaulted=1&availableOnly=1&search=%20Japan%20&sort=holders&sortDir=asc&page=3&pageSize=25"
      )
    );
    expect(query).toMatchObject({
      type: "sovereign",
      includeDefaulted: true,
      availableOnly: true,
      search: "Japan",
      sort: "holders",
      sortDir: "asc",
      page: 3,
      pageSize: 25,
    });
  });

  it("ignores unknown values and caps the page size", () => {
    const query = parseBondListingQuery(
      new URLSearchParams("type=funds&sort=revenue&sortDir=sideways&page=0&pageSize=5000")
    );
    expect(query.type).toBe("all");
    expect(query.sort).toBe("yield");
    expect(query.sortDir).toBe("desc");
    expect(query.page).toBe(1);
    expect(query.pageSize).toBe(BOND_LISTING_MAX_PAGE_SIZE);
  });
});

describe("countBondListings", () => {
  it("counts each tab over the whole book", () => {
    expect(
      countBondListings([
        bond({ _id: "a" }),
        bond({ _id: "b", defaulted: true }),
        bond({ _id: "c", issuerType: "sovereign" }),
        bond({ _id: "d", issuerType: "sovereign", defaulted: true }),
      ])
    ).toEqual({
      corpActive: 1,
      corpDefaulted: 1,
      sovActive: 1,
      sovDefaulted: 1,
      totalActive: 2,
      totalDefaulted: 2,
    });
  });
});

describe("queryBondListings", () => {
  it("opens on active corporate issues, highest yield first", () => {
    const page = queryBondListings(
      [
        bond({ _id: "low", yieldToMaturity: 2 }),
        bond({ _id: "high", yieldToMaturity: 9 }),
        bond({ _id: "mid", yieldToMaturity: 5 }),
        bond({ _id: "defaulted", defaulted: true }),
        bond({ _id: "sovereign", issuerType: "sovereign" }),
      ],
      parseBondListingQuery(new URLSearchParams("type=corporate"))
    );
    expect(page.bonds.map((b) => b._id)).toEqual(["high", "mid", "low"]);
    expect(page.totalCount).toBe(3);
    expect(page.counts.corpActive).toBe(3);
  });

  it("sends one page, not the whole book", () => {
    const bonds = Array.from({ length: 120 }, (_, index) =>
      bond({ _id: `bond-${index}`, yieldToMaturity: index })
    );
    const page = queryBondListings(bonds, parseBondListingQuery(new URLSearchParams("")));
    expect(page.bonds).toHaveLength(BOND_LISTING_PAGE_SIZE);
    expect(page.totalCount).toBe(120);
    expect(page.totalPages).toBe(12);
  });

  it("walks the pages without repeating a row", () => {
    const bonds = Array.from({ length: 25 }, (_, index) =>
      bond({ _id: `bond-${index}`, yieldToMaturity: index })
    );
    const first = queryBondListings(bonds, parseBondListingQuery(new URLSearchParams("page=1")));
    const last = queryBondListings(bonds, parseBondListingQuery(new URLSearchParams("page=3")));
    expect(last.bonds).toHaveLength(5);
    expect(first.bonds.some((b) => last.bonds.some((l) => l._id === b._id))).toBe(false);
  });

  it("clamps a page past the end instead of returning nothing", () => {
    const page = queryBondListings(
      [bond({ _id: "only" })],
      parseBondListingQuery(new URLSearchParams("page=9"))
    );
    expect(page.page).toBe(1);
    expect(page.bonds).toHaveLength(1);
  });

  it("filters on issuer name, maturity label, availability and the defaulted toggle", () => {
    const bonds = [
      bond({ _id: "acme", corporationName: "Acme Holdings" }),
      bond({ _id: "zenith", corporationName: "Zenith Rail", maturityLabel: "30 Year" }),
      bond({ _id: "sold-out", corporationName: "Acme Subsidiary", publicFloat: 0 }),
      bond({ _id: "old", corporationName: "Acme Legacy", defaulted: true }),
    ];
    const names = (params: string) =>
      queryBondListings(bonds, parseBondListingQuery(new URLSearchParams(params)))
        .bonds.map((b) => b._id)
        .sort();
    expect(names("search=acme")).toEqual(["acme", "sold-out"]);
    expect(names("search=30%20year")).toEqual(["zenith"]);
    expect(names("search=acme&availableOnly=1")).toEqual(["acme"]);
    expect(names("search=acme&includeDefaulted=1")).toEqual(["acme", "old", "sold-out"]);
  });

  it("sorts ascending when asked", () => {
    const page = queryBondListings(
      [bond({ _id: "few", holders: 1 }), bond({ _id: "many", holders: 40 })],
      parseBondListingQuery(new URLSearchParams("sort=holders&sortDir=asc"))
    );
    expect(page.bonds.map((b) => b._id)).toEqual(["few", "many"]);
  });
});
