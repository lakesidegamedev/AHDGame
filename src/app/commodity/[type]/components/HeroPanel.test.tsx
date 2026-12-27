// @vitest-environment happy-dom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import enCorporations from "../../../../../messages/en/corporations.json";
import deCorporations from "../../../../../messages/de/corporations.json";
import type { CommodityDetail } from "../types";
import type { CommodityMarketScope } from "../lib/marketScope";
import HeroPanel from "./HeroPanel";

// Resolve copy from the real English catalog so a missing key fails here.
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, params?: Record<string, string>) => {
    const copy = (enCorporations.corporations.commodityMarket as Record<string, string>)[key];
    if (copy === undefined) throw new Error(`Missing commodityMarket message: ${key}`);
    return copy.replace(/\{(\w+)\}/g, (_, name: string) => params?.[name] ?? "");
  },
}));
vi.mock("@/components/HeroImage", () => ({ HeroImage: () => null }));
vi.mock("@/components/BackButton", () => ({ default: () => null }));
vi.mock("@/components/sidebarWidgets/WatchButton", () => ({ WatchButton: () => null }));
vi.mock("@/contexts/RegisteredCountriesContext", () => ({
  useActivePreset: () => "2019-default",
  useRegisteredCountries: () => [],
}));

const data = {
  commodity: "natural_gas",
  label: "Natural Gas",
  icon: "NG",
  colors: "text-primary",
  unit: "units",
  basePrice: 100,
  annualPriceChange: 0,
} as unknown as CommodityDetail;

const scope = {
  marketPrice: 100,
  priceChange: 0,
  marketCaption: "Aggregated across all enabled countries.",
  supply: 25_200_000,
  demand: 4_000_000,
  balance: 21_200_000,
  imports: null,
  demandBasis: "stored",
  filled: null,
  spilloverRequested: 0,
  regionCount: 1,
} as unknown as CommodityMarketScope;

afterEach(cleanup);

describe("HeroPanel supply card", () => {
  it("shows concise supply figures with stock explanation in the tooltip", () => {
    render(
      <HeroPanel
        data={data}
        marketScope={{
          ...scope,
          fundedMarket: {
            supply: scope.supply,
            demand: scope.demand,
            spilloverRequested: 0,
            filled: null,
            funded: null,
            imports: 0,
            exports: 0,
          },
        }}
        activeCountry={null}
        forexEnabled={false}
        exchangeRates={{}}
        onSelectExchange={() => {}}
      />
    );

    const supplyCell = screen.getByText("World offers").parentElement!;
    expect(supplyCell.textContent).toContain("offered per turn");
    expect(supplyCell.getAttribute("title")).toMatch(/counted again every turn/);
    expect(supplyCell.getAttribute("title")).toContain("includes unsold stock");
  });

  it("shows carried old stock inline when present", () => {
    render(
      <HeroPanel
        data={data}
        marketScope={
          {
            ...scope,
            supply: 150,
            demand: 100,
            fundedMarket: {
              supply: 150,
              demand: 100,
              spilloverRequested: 0,
              filled: 100,
              funded: 100,
              imports: 0,
              exports: 0,
              carriedStock: 40,
            },
          } as unknown as CommodityMarketScope
        }
        activeCountry={null}
        forexEnabled={false}
        exchangeRates={{}}
        onSelectExchange={() => {}}
      />
    );
    expect(screen.getByText("per turn, incl. 40 units old stock")).toBeTruthy();
  });
});

describe("HeroPanel price basis", () => {
  it("labels the global figure as a world average", () => {
    render(
      <HeroPanel
        data={data}
        marketScope={scope}
        activeCountry={null}
        forexEnabled={false}
        exchangeRates={{}}
        onSelectExchange={() => {}}
      />
    );
    expect(screen.getByText("World average price")).toBeTruthy();
  });

  it("names the country market and its currency", () => {
    render(
      <HeroPanel
        data={data}
        marketScope={{ ...scope, marketLabel: "US Market" } as unknown as CommodityMarketScope}
        activeCountry="US"
        forexEnabled={false}
        exchangeRates={{}}
        onSelectExchange={() => {}}
      />
    );
    expect(screen.getByText("US Market price (USD)")).toBeTruthy();
  });
});

describe("HeroPanel balance cell", () => {
  it("shows local producer sales instead of a surplus for an exporting country", () => {
    render(
      <HeroPanel
        data={data}
        marketScope={
          {
            ...scope,
            supply: 164_700,
            demand: 74_700,
            balance: 90_000,
            imports: 5_800,
            demandBasis: "funded_orders",
            filled: 76_200,
            spilloverRequested: 1_500,
            fundedMarket: {
              supply: 164_700,
              demand: 74_700,
              spilloverRequested: 1_500,
              filled: 76_200,
              funded: 65_400,
              imports: 5_800,
              exports: 91_500,
            },
          } as unknown as CommodityMarketScope
        }
        activeCountry="US"
        forexEnabled={false}
        exchangeRates={{}}
        onSelectExchange={() => {}}
      />
    );
    expect(screen.getByTestId("hero-sold").textContent).toContain("161,900 units per turn");
    expect(screen.getByTestId("hero-sold").textContent).toContain("98% of offers");
    expect(screen.getByText("Local offers")).toBeTruthy();
    expect(screen.getByText("Domestic first-choice orders")).toBeTruthy();
    expect(screen.getByText("91,500 units")).toBeTruthy();
    expect(screen.getByText("170,500 units per turn")).toBeTruthy();
    expect(screen.getByText("167,700 units per turn")).toBeTruthy();
    expect(screen.queryByText(/surplus/i)).toBeNull();
  });

  it("describes a plain gap without calling it a surplus", () => {
    render(
      <HeroPanel
        data={data}
        marketScope={scope}
        activeCountry={null}
        forexEnabled={false}
        exchangeRates={{}}
        onSelectExchange={() => {}}
      />
    );
    expect(screen.getByTestId("hero-gap").textContent).toContain("more offered than ordered");
    expect(screen.queryByText(/surplus/i)).toBeNull();
  });
});

describe("supply copy catalogs", () => {
  it("has the supply keys in every locale", () => {
    for (const catalog of [enCorporations, deCorporations]) {
      const market = catalog.corporations.commodityMarket as Record<string, string>;
      for (const key of ["supplyOfferedPerDay", "supplyIncludesStock", "supplyOfferedExplanation"])
        expect(market[key]).toBeTruthy();
    }
  });
});
