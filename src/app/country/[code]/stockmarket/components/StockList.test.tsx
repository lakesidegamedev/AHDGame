/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { StockList } from "./StockList";
import type { StockListing } from "../types";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (x: number) => `Amt${x}`,
    formatPrice: (x: number) => `Px${x}`,
    formatListingPrice: (x: number, code?: string | null) => (code ? `${code}${x}` : `Px${x}`),
  }),
}));

vi.mock("@/contexts/RegisteredCountriesContext", () => ({
  useCountryDisplayName: () => (id: string) => id,
}));

const base: Omit<StockListing, "_id" | "name" | "totalShares" | "publicFloat"> = {
  sequentialId: 1,
  type: "manufacturing",
  typeLabel: "Manufacturing",
  headquartersState: "NY",
  headquartersStateName: "New York",
  sharePrice: 10,
  marketCap: 10000,
  totalRevenue: 1000,
  income: 100,
  priceChange1h: 1,
  priceChange24h: 5,
  priceChange48h: 5,
  avgSectorGrowth: 0,
  exchange: "NYSE",
  ceo: null,
};

const tradable: StockListing = {
  ...base,
  _id: "pub",
  name: "Pub Co",
  totalShares: 1000,
  publicFloat: 500,
  isTradable: true,
};

const soe = (id: string, name: string): StockListing => ({
  ...base,
  _id: id,
  name,
  totalShares: 0,
  publicFloat: 0,
  priceChange1h: NaN,
  priceChange24h: NaN,
  priceChange48h: NaN,
  isNatcorp: true,
  countryOwnerId: "RU",
  isTradable: false,
});

describe("StockList non-tradable state", () => {
  it("uses starting weights for grouped state-owned listings", () => {
    render(
      <StockList
        timeframe="24h"
        listings={[
          {
            ...tradable,
            _id: "large",
            isNatcorp: true,
            countryOwnerId: "RU",
            marketCapAnchor: 1_000_000,
            priceChange24h: 0,
          },
          {
            ...tradable,
            _id: "small",
            isNatcorp: true,
            countryOwnerId: "RU",
            marketCapAnchor: 1_000,
            priceChange24h: 1_000_000,
          },
        ]}
      />
    );
    expect(screen.getByText("+0.10%")).toBeTruthy();
    expect(screen.getByText("6M Change")).toBeTruthy();
  });
  it("renders a non-tradable badge for zero-share SOEs and never NaN%", () => {
    render(<StockList listings={[tradable, soe("s1", "SoE One"), soe("s2", "SoE Two")]} />);

    expect(screen.getByText("+5.00%")).toBeDefined();
    expect(document.body.textContent).not.toContain("NaN%");
    // Collapsed SoE group row carries the non-tradable state.
    expect(screen.getByText("Non-tradable")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /state-owned enterprises/i }));
    expect(screen.getAllByText("Non-tradable").length).toBeGreaterThanOrEqual(2);
    expect(document.body.textContent).not.toContain("NaN%");
  });

  it("falls back to the canonical predicate for pre-flag legacy rows", () => {
    // Pre-#2033 snapshots persist no isTradable flag and can carry NaN
    // returns on zero-share rows. The UI must still classify them as
    // non-tradable from shares/float alone, never rendering NaN%.
    const { isTradable: _dropped, ...legacySoe } = soe("legacy", "Legacy SoE");
    void _dropped;
    expect("isTradable" in legacySoe).toBe(false);
    render(<StockList listings={[tradable, legacySoe]} />);

    expect(document.body.textContent).not.toContain("NaN%");
    expect(screen.getByText("Non-tradable")).toBeDefined();
  });
});

describe("StockList quote", () => {
  it("prints the listing-currency price, not a converted anchor mirror", () => {
    render(
      <StockList
        listings={[
          { ...tradable, sharePrice: 72.84, sharePriceAnchor: 53.96, liquidCurrencyCode: "USD" },
        ]}
      />
    );
    expect(screen.getByText("USD72.84")).toBeTruthy();
    expect(document.body.textContent).not.toContain("53.96");
  });

  it("falls back to the anchor mirror for legacy rows without a currency", () => {
    render(<StockList listings={[{ ...tradable, sharePrice: 9, sharePriceAnchor: 7 }]} />);
    expect(screen.getByText("Px7")).toBeTruthy();
  });
});

describe("StockList management labels", () => {
  it("labels explicit NPP and character CEOs, independent of the legacy NPP flag", () => {
    render(
      <StockList
        listings={[
          { ...tradable, _id: "npp", name: "NPP Corp", ceoType: "npp", isNpp: true },
          { ...tradable, _id: "player", name: "Player Corp", ceoType: "character", isNpp: true },
        ]}
      />
    );
    expect(screen.getByText("NPP-run")).toBeTruthy();
    expect(screen.getByText("Player-run")).toBeTruthy();
  });

  it("leaves missing and other CEO types unlabeled", () => {
    render(
      <StockList
        listings={[
          { ...tradable, _id: "legacy", name: "Legacy Corp" },
          { ...tradable, _id: "imperial", name: "Imperial Corp", ceoType: "imperial" },
        ]}
      />
    );
    expect(screen.queryByText("Player-run")).toBeNull();
    expect(screen.queryByText("NPP-run")).toBeNull();
  });
});

describe("StockList trade shortcut", () => {
  it("links tradable rows with float to the share ticket", () => {
    render(<StockList listings={[{ ...tradable, tickerSymbol: "PUB" }]} />);
    const link = screen.getByRole("link", { name: "Trade PUB" });
    expect(link.getAttribute("href")).toBe("/corporation/1?tab=shares&trade=1");
  });

  it("omits the shortcut for non-tradable rows and empty floats", () => {
    render(
      <StockList
        listings={[
          { ...tradable, _id: "dry", name: "Dry Co", sequentialId: 2, publicFloat: 0 },
          soe("s1", "SoE One"),
        ]}
      />
    );
    expect(screen.queryByRole("link", { name: /^Trade / })).toBeNull();
  });
});

describe("StockList growth line", () => {
  it("shows no growth figure when the average is exactly zero", () => {
    render(<StockList listings={[{ ...tradable, avgSectorGrowth: 0 }]} />);
    expect(document.body.textContent).not.toContain("% growth");
  });
  it("shows a signed growth figure when there is one", () => {
    render(<StockList listings={[{ ...tradable, avgSectorGrowth: 2.5 }]} />);
    expect(document.body.textContent).toContain("+2.5% growth");
  });
});

describe("StockList serverPagination mode", () => {
  it("delegates page, sort, and search changes and shows server total counts", () => {
    const onPageChange = vi.fn();
    const onSortChange = vi.fn();
    const onSearchChange = vi.fn();
    render(
      <StockList
        listings={[tradable]}
        timeframe="24h"
        serverPagination={{
          page: 1,
          pageSize: 50,
          totalCount: 120,
          totalPages: 3,
          sortField: "marketCap",
          sortDir: "desc",
          search: "",
          onPageChange,
          onSortChange,
          onSearchChange,
        }}
      />
    );

    expect(document.body.textContent).toContain("Showing 1–50 of 120");
    expect(document.body.textContent).toContain("Page 1 / 3");

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(onPageChange).toHaveBeenCalledWith(2);

    fireEvent.click(screen.getByRole("button", { name: /Price/ }));
    expect(onSortChange).toHaveBeenCalledWith("sharePrice", "desc");

    fireEvent.click(screen.getByRole("button", { name: /Market cap/ }));
    expect(onSortChange).toHaveBeenCalledWith("marketCap", "asc");

    fireEvent.change(screen.getByPlaceholderText("Search corporations..."), {
      target: { value: "pub" },
    });
    expect(onSearchChange).toHaveBeenCalledWith("pub");
  });

  it("positions the sr-only Trade column header relatively so it stays clipped in the table scroller", () => {
    render(<StockList listings={[tradable]} />);
    const sr = screen.getByText("Trade", { selector: "th .sr-only" });
    expect(sr.closest("th")?.className.split(" ")).toContain("relative");
  });

  it("shows the currently sorted column on narrow screens", () => {
    const props = {
      listings: [tradable],
      timeframe: "24h" as const,
      serverPagination: {
        page: 1,
        pageSize: 50,
        totalCount: 1,
        totalPages: 1,
        sortField: "marketCap" as const,
        sortDir: "desc" as const,
        search: "",
        onPageChange: vi.fn(),
        onSortChange: vi.fn(),
        onSearchChange: vi.fn(),
      },
    };
    const { rerender } = render(<StockList {...props} />);
    const marketCapHeader = screen
      .getAllByRole("columnheader")
      .find((th) => th.textContent?.includes("Market cap"));
    expect(marketCapHeader?.className).not.toContain("hidden");
    expect(screen.getByText(`Amt${tradable.marketCap}`).className).not.toContain("hidden");

    rerender(
      <StockList
        {...props}
        serverPagination={{ ...props.serverPagination, sortField: "revenue" }}
      />
    );
    const revenueHeader = screen
      .getAllByRole("columnheader")
      .find((th) => th.textContent?.includes("Revenue"));
    expect(revenueHeader?.className).not.toContain("hidden");
    expect(screen.getByText(`Amt${tradable.totalRevenue}`).className).not.toContain("hidden");
  });
});
