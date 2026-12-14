import { describe, expect, it } from "vitest";
import {
  BOND_PAGE_SIZE,
  BOND_PAGE_SIZE_MAX,
  countBonds,
  parseBondListingQuery,
  selectBondPage,
  type BondListingQuery,
} from "./listing";

function bond(over: Partial<Record<string, unknown>> = {}) {
  return {
    issuerType: "corporation",
    corporationName: "Acme Corp",
    maturityLabel: "5 Year",
    defaulted: false,
    publicFloat: 100,
    couponRate: 5,
    turnsRemaining: 40,
    holders: 3,
    yieldToMaturity: 6,
    ...over,
  };
}

function query(over: Partial<BondListingQuery> = {}): BondListingQuery {
  return {
    type: "all",
    showDefaulted: false,
    availableOnly: false,
    search: "",
    sort: "yield",
    sortDir: "desc",
    page: 1,
    pageSize: BOND_PAGE_SIZE,
    ...over,
  };
}

describe("parseBondListingQuery", () => {
  it("falls back to the first page of the full listing", () => {
    const parsed = parseBondListingQuery(new URLSearchParams());
    expect(parsed).toMatchObject({
      type: "all",
      showDefaulted: false,
      availableOnly: false,
      sort: "yield",
      sortDir: "desc",
      page: 1,
      pageSize: BOND_PAGE_SIZE,
    });
  });

  it("caps the page size and ignores unknown sort fields", () => {
    const parsed = parseBondListingQuery(
      new URLSearchParams("pageSize=5000&page=0&sort=bogus&type=preferred&search=%20US%20")
    );
    expect(parsed.pageSize).toBe(BOND_PAGE_SIZE_MAX);
    expect(parsed.page).toBe(1);
    expect(parsed.sort).toBe("yield");
    expect(parsed.type).toBe("all");
    expect(parsed.search).toBe("us");
  });
});

describe("countBonds", () => {
  it("counts each type separately, defaulted included", () => {
    expect(
      countBonds([
        bond(),
        bond({ defaulted: true }),
        bond({ issuerType: "sovereign" }),
        bond({ issuerType: "sovereign", defaulted: true }),
      ])
    ).toEqual({ corpActive: 1, corpDefaulted: 1, sovActive: 1, sovDefaulted: 1 });
  });
});

describe("selectBondPage", () => {
  const book = [
    bond({ corporationName: "Zeta", yieldToMaturity: 4 }),
    bond({ corporationName: "Alpha", yieldToMaturity: 9 }),
    bond({ corporationName: "Gone", defaulted: true, yieldToMaturity: 30 }),
    bond({ issuerType: "sovereign", corporationName: "Japan", yieldToMaturity: 2 }),
  ];

  it("hides defaulted issues until asked and keeps the tab filter", () => {
    expect(
      selectBondPage(book, query({ type: "corporate" })).bonds.map((b) => b.corporationName)
    ).toEqual(["Alpha", "Zeta"]);
    expect(
      selectBondPage(book, query({ type: "corporate", showDefaulted: true })).bonds.map(
        (b) => b.corporationName
      )
    ).toEqual(["Gone", "Alpha", "Zeta"]);
  });

  it("pages the filtered set and clamps an out-of-range page", () => {
    const paged = selectBondPage(book, query({ showDefaulted: true, pageSize: 2 }));
    expect(paged).toMatchObject({ totalCount: 4, totalPages: 2, page: 1 });
    const second = selectBondPage(book, query({ showDefaulted: true, pageSize: 2, page: 2 }));
    expect(second.bonds.map((b) => b.corporationName)).toEqual(["Zeta", "Japan"]);
    expect(selectBondPage(book, query({ showDefaulted: true, pageSize: 2, page: 9 })).page).toBe(2);
  });

  it("matches the search against the issuer and the series label", () => {
    expect(
      selectBondPage(book, query({ search: "jap" })).bonds.map((b) => b.corporationName)
    ).toEqual(["Japan"]);
    expect(selectBondPage(book, query({ search: "5 year" })).totalCount).toBe(3);
  });
});
