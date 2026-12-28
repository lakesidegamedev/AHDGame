/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, fireEvent, cleanup, within } from "@testing-library/react";
import { clearMarketJsonCache } from "./useMarketJson";

vi.mock("@/contexts/AuthDataContext", () => ({
  useAuthMe: () => ({ navData: null }),
  useHasSession: () => true,
}));
vi.mock("@/hooks/useGameEvents", () => ({ useGameTurnStatus: () => null }));
vi.mock("@/contexts/RegisteredCountriesContext", () => ({
  useEnabledCountries: () => ["US", "UK", "JP"],
  useCountryDisplayName: () => (id: string) => id,
  useActivePreset: () => "2027-default",
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => (key === "tab" ? "Sub. Groups" : key),
}));

let search = "";
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search),
  usePathname: () => "/market",
  useRouter: () => ({ replace }),
}));
vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (x: number) => `A${x}`,
    formatPrice: (x: number) => `P${x}`,
    formatListingPrice: (x: number) => `P${x}`,
  }),
}));
vi.mock("@/app/country/[code]/stockmarket/components/MarketOverview", () => ({
  StockMarketChart: ({ exchangeFilter }: { exchangeFilter: string }) => (
    <div data-testid="market-chart" data-exchange={exchangeFilter} />
  ),
}));
vi.mock("@/app/country/[code]/stockmarket/components/WealthList", () => ({
  WealthList: ({ entries }: { entries: unknown[] }) => <div>wealth-list-{entries.length}</div>,
}));
vi.mock("@/app/country/[code]/stockmarket/components/StockList", () => ({
  StockList: () => <div>stock-list</div>,
}));
vi.mock("@/app/country/[code]/stockmarket/components/BondTable", () => ({
  BondTable: () => <div>bond-table</div>,
}));
vi.mock("@/app/country/[code]/stockmarket/components/FundTable", () => ({
  FundTable: () => <div>fund-table</div>,
}));

import { MarketHub } from "./MarketHub";

const commodity = (id: string, price: number) => ({
  commodity: id,
  label: id,
  icon: "",
  colors: "",
  unit: "t",
  basePrice: 100,
  globalPrice: price,
  globalSupply: 10,
  globalDemand: 20,
  exchangeSupply: 0,
  exchangeDemand: 0,
  priceChange: 1,
});
const offer = (ai: boolean) => ({
  id: "o1",
  corporationId: "c1",
  corporationName: "Acme",
  slot: 1,
  own: false,
  ai,
  side: "sell",
  commodity: "oil",
  volumeCap: 5,
  pricePremium: 0.1,
  expiresAtTurn: 50,
});

let calls: string[];
beforeEach(() => {
  cleanup();
  clearMarketJsonCache();
  window.localStorage.clear();
  replace.mockClear();
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      const json = (b: unknown) => ({ ok: true, json: async () => b });
      if (url.startsWith("/api/commodities"))
        return json({
          commodities: [commodity("oil", 120), commodity("coal", 80), commodity("gas", 100)],
        });
      if (url.startsWith("/api/supply-offers"))
        return json({
          enabled: true,
          offers: [offer(true)],
          myCorporations: [],
          currentTurn: 1,
          page: 1,
          hasMore: false,
          total: 7,
        });
      if (url.startsWith("/api/sectors"))
        return json({
          page: 1,
          totalPages: 1,
          totalItems: 3,
          sectors: [],
          counts: { unowned: 0, owned: 0, forSale: 3 },
        });
      if (url.includes("market-cap-history"))
        return json({
          points: [
            { turn: 1, marketCap: 100 },
            { turn: 2, marketCap: 110 },
          ],
        });
      return json({});
    })
  );
});

describe("MarketHub", () => {
  it("puts the chart on top, without headline tiles, and collapses it", async () => {
    search = "";
    window.localStorage.clear();
    render(<MarketHub />);
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe(
      "true"
    );
    expect(await screen.findByTestId("market-chart")).toBeTruthy();
    expect(screen.queryByText("Market index")).toBeNull();
    expect(screen.queryByText("Open supply offers")).toBeNull();
    const toggle = screen.getByRole("button", { name: "Hide chart" });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    fireEvent.click(toggle);
    expect(screen.queryByTestId("market-chart")).toBeNull();
    expect(window.localStorage.getItem("market.chartOpen")).toBe("0");
    await waitFor(() => expect(calls.some((u) => u.startsWith("/api/bonds"))).toBe(true));
  });

  it("counts open Supply Deals from all sources on Overview", async () => {
    search = "";
    render(<MarketHub />);

    expect(await screen.findByText("7 open across all sources")).toBeTruthy();
    expect(
      calls.some((url) => url.startsWith("/api/supply-offers") && url.includes("kind=all"))
    ).toBe(true);
  });

  it("restores a collapsed chart from storage", async () => {
    search = "";
    window.localStorage.setItem("market.chartOpen", "0");
    render(<MarketHub />);
    await waitFor(() => expect(calls.some((u) => u.startsWith("/api/bonds"))).toBe(true));
    const toggle = await screen.findByRole("button", { name: "Show chart" });
    expect(toggle.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByTestId("market-chart")).toBeNull();
  });

  it("renders the server commodity preview without fetching full listings on hydration", async () => {
    search = "";
    render(<MarketHub previews={{ stocks: [], movers: [commodity("oil", 120)], capped: [] }} />);
    expect(screen.getByRole("link", { name: /oil/ })).toBeTruthy();
    await waitFor(() => expect(calls.some((u) => u.startsWith("/api/bonds"))).toBe(true));
    expect(calls.some((u) => u.startsWith("/api/commodities"))).toBe(false);
    expect(calls.some((u) => u.includes("preview=5") && u.startsWith("/api/stock-exchange"))).toBe(
      false
    );
  });

  it("does not fetch bonds or funds on an unrelated tab", async () => {
    search = "tab=commodities";
    render(<MarketHub />);
    await waitFor(() => expect(screen.getByRole("link", { name: /oil/ })).toBeTruthy(), {
      timeout: 5000,
    });
    expect(
      calls.some((u) => u.startsWith("/api/bonds") || u.startsWith("/api/investment-funds"))
    ).toBe(false);
  });

  it("filters all sectors for sale and resets pagination when a filter changes", async () => {
    search = "tab=sectors";
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((async (url: string, init?: RequestInit) => {
      if (!url.startsWith("/api/sectors?")) return fetchDefault(url, init);
      calls.push(url);
      const { searchParams } = new URL(url, "https://market.test");
      const hasCountry = searchParams.get("country") === "JP";
      const hasIndustry = searchParams.get("type") === "manufacturing";
      const empty = hasCountry && hasIndustry;
      return {
        ok: true,
        json: async () => ({
          page: Number(searchParams.get("page")),
          totalPages: hasCountry ? 1 : 51,
          totalItems: empty ? 0 : hasCountry ? 1 : 2501,
          sectors: empty
            ? []
            : [
                {
                  id: "site",
                  sectorTypeLabel: "Manufacturing",
                  stateName: "Tokyo",
                  revenueAnchor: 1,
                },
              ],
          filters: {
            countries: [{ value: "JP", label: "Japan" }],
            sectorTypes: [{ value: "manufacturing", label: "Manufacturing" }],
          },
        }),
      };
    }) as typeof fetch);
    render(<MarketHub />);
    expect(await screen.findByText("Page 1 of 51")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Page 2 of 51")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Country" }), {
      target: { value: "JP" },
    });
    expect(await screen.findByText("Page 1 of 1")).toBeTruthy();
    expect(calls).toContain("/api/sectors?view=forSale&sort=revenue&dir=desc&page=1&country=JP");

    fireEvent.change(screen.getByRole("combobox", { name: "Industry" }), {
      target: { value: "manufacturing" },
    });
    expect(await screen.findByText("No sectors match these filters.")).toBeTruthy();
    expect(calls).toContain(
      "/api/sectors?view=forSale&sort=revenue&dir=desc&page=1&country=JP&type=manufacturing"
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Industry" }), { target: { value: "" } });
    expect(await screen.findByText("Page 1 of 1")).toBeTruthy();
  });

  it("shows the wealth list tab for the selected exchange", async () => {
    search = "tab=wealth&exchange=UK";
    vi.mocked(fetch).mockImplementation((async (url: string) => {
      calls.push(url);
      return { ok: true, json: async () => ({ entries: [{ name: "a" }, { name: "b" }] }) };
    }) as never);
    render(<MarketHub />);
    await waitFor(() => expect(screen.getByText("wealth-list-2")).toBeTruthy());
    expect(calls.some((u) => u.startsWith("/api/stock-exchange/wealth-list?exchange="))).toBe(true);
  });

  it("syncs the tab to the url", () => {
    search = "exchange=UK&view=recent";
    render(<MarketHub />);
    fireEvent.click(screen.getByRole("tab", { name: "Bonds" }));
    expect(replace).toHaveBeenCalledWith("/market?exchange=UK&view=recent&tab=bonds", {
      scroll: false,
    });
  });

  it("links each tab to its panel and exposes only the selected panel", () => {
    search = "tab=commodities";
    render(<MarketHub />);

    const tablist = screen.getByRole("tablist", { name: "Market sections" });
    const activePanel = screen.getByRole("tabpanel", { name: "Commodities" });
    expect(screen.getAllByRole("tabpanel")).toEqual([activePanel]);
    for (const tab of within(tablist).getAllByRole("tab")) {
      const panel = document.getElementById(tab.getAttribute("aria-controls")!);
      expect(panel?.getAttribute("role")).toBe("tabpanel");
      expect(panel?.getAttribute("aria-labelledby")).toBe(tab.id);
      expect(panel?.hidden).toBe(panel !== activePanel);
      expect(tab.tabIndex).toBe(panel === activePanel ? 0 : -1);
      if (panel !== activePanel) expect(panel?.childElementCount).toBe(0);
    }
  });

  it("moves and scrolls keyboard focus without changing the selected tab or fetching other panels", async () => {
    search = "tab=commodities";
    render(<MarketHub />);
    await screen.findByText("oil", {}, { timeout: 5000 });

    const commodities = screen.getByRole("tab", { name: "Commodities" });
    const overview = screen.getByRole("tab", { name: "Overview" });
    const currencies = screen.getByRole("tab", { name: "Currencies" });
    const bonds = screen.getByRole("tab", { name: "Bonds" });
    const stocks = screen.getByRole("tab", { name: "Stocks" });
    const scroll = vi.spyOn(currencies, "scrollIntoView");
    act(() => commodities.focus());

    const moves = [
      [commodities, "Home", overview],
      [overview, "ArrowLeft", currencies],
      [currencies, "ArrowRight", overview],
      [overview, "ArrowRight", stocks],
      [stocks, "ArrowRight", bonds],
      [bonds, "End", currencies],
    ] as const;
    for (const [from, key, to] of moves) {
      fireEvent.keyDown(from, { key });
      expect(document.activeElement).toBe(to);
      expect(screen.getAllByRole("tab").filter((tab) => tab.tabIndex === 0)).toEqual([to]);
      expect(commodities.getAttribute("aria-selected")).toBe("true");
    }

    const panel = screen.getByRole("tabpanel", { name: "Commodities" });
    act(() => panel.focus());
    expect(commodities.tabIndex).toBe(0);
    expect(currencies.tabIndex).toBe(-1);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    expect(replace).not.toHaveBeenCalled();
    expect(calls.some((url) => url.startsWith("/api/bonds"))).toBe(false);
  });

  it.each(["Enter", " "])("activates the focused tab with key %j", async (key) => {
    search = "tab=stocks&exchange=UK&view=recent";
    const { rerender } = render(<MarketHub />);
    const stocks = screen.getByRole("tab", { name: "Stocks" });
    const bonds = screen.getByRole("tab", { name: "Bonds" });
    const bondsPanelId = bonds.getAttribute("aria-controls");
    act(() => stocks.focus());
    fireEvent.keyDown(stocks, { key: "ArrowRight" });

    expect(document.activeElement).toBe(bonds);
    expect(replace).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(bonds, { key })).toBe(false);
    expect(replace).toHaveBeenCalledExactlyOnceWith("/market?tab=bonds&exchange=UK&view=recent", {
      scroll: false,
    });

    search = "tab=bonds&exchange=UK&view=recent";
    rerender(<MarketHub />);
    expect(bonds.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel", { name: "Bonds" }).id).toBe(bondsPanelId);
    await waitFor(() => expect(calls.some((url) => url.startsWith("/api/bonds"))).toBe(true));
  });

  it("restores exchange selection on the chart and writes the selected venue to the URL", async () => {
    search = "tab=stocks";
    render(<MarketHub />);
    expect((await screen.findByTestId("market-chart")).getAttribute("data-exchange")).toBe(
      "global"
    );
    fireEvent.click(screen.getAllByRole("button", { name: "NYSE" })[0]);
    expect(replace).toHaveBeenCalledWith("/market?tab=stocks&exchange=US", { scroll: false });
    await waitFor(() => expect(screen.getByText("No listed corporations yet.")).toBeTruthy());
  });

  it("restores a selected exchange from the URL and loads compare totals only when requested", async () => {
    search = "tab=stocks&exchange=JP";
    render(<MarketHub />);
    expect((await screen.findByTestId("market-chart")).getAttribute("data-exchange")).toBe("JP");
    await waitFor(() => expect(screen.getByText("No listed corporations yet.")).toBeTruthy());
    const initialNikkeiRequests = calls.filter((url) => url.includes("exchange=nikkei")).length;
    expect(initialNikkeiRequests).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    await waitFor(() =>
      expect(calls.filter((url) => url.includes("exchange=nikkei")).length).toBeGreaterThan(
        initialNikkeiRequests
      )
    );
    await waitFor(() => expect(screen.getByText("No listed corporations yet.")).toBeTruthy());
  });

  it("shows a preview error for invalid JSON and can retry the failed preview", async () => {
    search = "";
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    let commodityRequests = 0;
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (String(input) === "/api/commodities" && ++commodityRequests === 1) {
        return Promise.resolve(new Response("invalid JSON"));
      }
      return originalFetch(input, init);
    });
    render(<MarketHub />);
    const preview = within(
      screen.getByRole("heading", { name: "Commodities" }).closest("section")!
    );
    expect((await preview.findByRole("alert")).textContent).toBe("Could not load this section.");
    fireEvent.click(preview.getByRole("button", { name: "Retry" }));
    expect(await preview.findByText("oil")).toBeTruthy();
    expect(preview.queryByRole("alert")).toBeNull();
    expect(commodityRequests).toBe(2);
  });

  it("keeps successful Compare rows and retries only unavailable exchanges", async () => {
    search = "exchange=JP";
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    let nikkeiRequests = 0;
    let globalRequests = 0;
    vi.mocked(fetch).mockImplementation((input, init) => {
      const url = String(input);
      if (!url.includes("summary=1")) return originalFetch(input, init);
      if (url.includes("exchange=global")) globalRequests++;
      if (url.includes("exchange=nikkei") && ++nikkeiRequests === 1) {
        return Promise.resolve(new Response(null, { status: 503 }));
      }
      return Promise.resolve(Response.json({ totalCount: 4, totalMarketCap: 123 }));
    });
    render(<MarketHub />);
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    const compare = within(screen.getByRole("group", { name: "Exchange comparison" }));
    const unavailable = await compare.findByText("Unavailable");
    const row = unavailable.closest("button");
    expect(row?.getAttribute("aria-pressed")).toBe("true");
    expect(compare.getByRole("button", { name: "Global 4 · A123" })).toBeTruthy();
    fireEvent.click(compare.getByRole("button", { name: "Retry unavailable exchanges" }));
    await waitFor(() => expect(row?.textContent).toContain("4 · A123"));
    expect(compare.queryByText("Unavailable")).toBeNull();
    expect(nikkeiRequests).toBe(2);
    expect(globalRequests).toBe(1);
  });

  it("labels NPP offers and defaults the supply tab to players", async () => {
    search = "tab=supply";
    render(<MarketHub />);
    // The supply panel is a dynamic chunk; a cold transform in the test
    // runner takes longer than the 1s default wait.
    await waitFor(() => expect(screen.getAllByText("NPP").length).toBeGreaterThan(0), {
      timeout: 5000,
    });
    expect(screen.queryByText("AI")).toBeNull();
    expect(screen.getByRole("button", { name: "Players" }).getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(calls.some((u) => u.startsWith("/api/supply-offers") && u.includes("kind=player"))).toBe(
      true
    );
    fireEvent.click(screen.getByRole("button", { name: "Seeking (buy)" }));
    await waitFor(() =>
      expect(calls.some((u) => u.includes("side=buy") && u.includes("kind=player"))).toBe(true)
    );
  });

  it("shows volume, value and a premium chip for an offer", async () => {
    search = "tab=supply";
    render(<MarketHub />);
    await waitFor(() => expect(screen.getByText("Market +10%")).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByText("Offering")).toBeTruthy();
    expect(screen.getByText("~A28")).toBeTruthy();
  });

  it("falls back to the overview for an unknown tab", () => {
    search = "tab=bogus";
    render(<MarketHub />);
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe(
      "true"
    );
  });

  it("loads the stocks tab with paginated server parameters and summary on compare", async () => {
    search = "tab=stocks";
    vi.mocked(fetch).mockImplementation((async (url: string) => {
      calls.push(url);
      return {
        ok: true,
        json: async () => ({
          exchange: "GLOBAL",
          exchangeName: "Global",
          listings: [{ _id: "c1", name: "Acme" }],
          page: 1,
          pageSize: 50,
          totalCount: 120,
          totalPages: 3,
          nppCount: 15,
          hasMore: true,
        }),
      };
    }) as never);

    render(<MarketHub />);
    await waitFor(() => expect(screen.getByText("stock-list")).toBeTruthy(), { timeout: 5000 });

    const stockRequest = calls.find((u) => u.startsWith("/api/stock-exchange?exchange=global"));
    expect(stockRequest).toBeTruthy();
    expect(stockRequest).toContain("page=1");
    expect(stockRequest).toContain("pageSize=50");
    expect(stockRequest).toContain("sort=marketCap");
    expect(stockRequest).toContain("sortDir=desc");
    expect(stockRequest).toContain("owner=all");
    expect(stockRequest).toContain("includeNpp=1");

    fireEvent.click(screen.getByRole("button", { name: "Player only" }));
    await waitFor(() =>
      expect(
        calls.some(
          (u) =>
            u.startsWith("/api/stock-exchange?exchange=global") &&
            u.includes("owner=player") &&
            u.includes("includeNpp=0")
        )
      ).toBe(true)
    );

    fireEvent.click(
      screen.getByRole("button", { name: (content) => content.startsWith("NPP only") })
    );
    await waitFor(() =>
      expect(
        calls.some(
          (u) => u.startsWith("/api/stock-exchange?exchange=global") && u.includes("owner=npp")
        )
      ).toBe(true)
    );

    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    await waitFor(() =>
      expect(
        calls.some((u) => u.startsWith("/api/stock-exchange?exchange=") && u.includes("summary=1"))
      ).toBe(true)
    );
  });
});
