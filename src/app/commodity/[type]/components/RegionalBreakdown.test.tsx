// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import RegionalBreakdown, { regionFooterRows } from "./RegionalBreakdown";

vi.mock("@/contexts/RegisteredCountriesContext", () => ({
  useCountryDisplayName: () => (id: string) =>
    ({ US: "United States", DE: "Germany", JP: "Japan", CN: "China", AT: "Austria" })[id] ?? id,
  useEnabledCountries: () => ["US"],
}));
vi.mock("@/components/CountryFlag", () => ({ CountryFlag: () => null }));

afterEach(cleanup);

const base = {
  stateSupply: { CA: 10 },
  stateDemand: { CA: 12 },
  statePrices: {},
  stateCountryMap: { CA: "US" },
  globalPrice: 100,
  forexEnabled: false,
  exchangeRates: {},
  unit: "units",
};

describe("RegionalBreakdown", () => {
  it("uses the state card’s rounded freight balance", () => {
    render(
      <RegionalBreakdown
        {...base}
        reconcileFreight
        stateSupply={{ CA: 10.4 }}
        stateDemand={{ CA: 5.6 }}
        nationalSupply={{ US: 20.4 }}
        nationalDemand={{ US: 25.6 }}
        unit="TEU"
      />
    );
    expect(screen.getAllByText("10 TEU").length).toBeGreaterThan(0);
    expect(screen.getAllByText("6 TEU").length).toBeGreaterThan(0);
    expect(screen.getAllByText("+4 TEU").length).toBeGreaterThan(0);
    expect(screen.queryByText("+4.8 TEU")).toBeNull();
    const national = within(screen.getByRole("row", { name: /country total/i }));
    expect(national.getByText("20 TEU")).toBeTruthy();
    expect(national.getByText("26 TEU")).toBeTruthy();
    expect(national.getByText("-6 TEU")).toBeTruthy();
  });

  it("makes the rendered regional and national freight rows add up", () => {
    const [other, total] = regionFooterRows({
      ids: ["CA"],
      visible: ["CA"],
      stateSupply: { CA: 4507.95 },
      stateDemand: { CA: 1382.69 },
      total: { supply: 47655.88, demand: 49890.46 },
      reconcileFreight: true,
    });

    expect(other.label).toBe("Other national volume");
    expect(4508 + other.supply).toBe(total.supply);
    expect(1383 + other.demand).toBe(total.demand);
  });

  it("lists countries without regions as economy-only rows without repeating active countries", () => {
    render(
      <RegionalBreakdown
        {...base}
        nationalSupply={{ US: 10, DE: 40, JP: 5 }}
        nationalDemand={{ US: 12, DE: 30, JP: 0 }}
      />
    );
    expect(screen.getByText(/Other countries \(2\)/)).toBeTruthy();
    expect(screen.getByText("Germany")).toBeTruthy();
    expect(screen.getByText("Japan")).toBeTruthy();
    expect(screen.getByText("1 active · 2 other")).toBeTruthy();
    expect(screen.queryAllByText("United States")).toHaveLength(1);
  });

  it("hides economy-only country regions by default and toggles each country individually", () => {
    render(
      <RegionalBreakdown
        {...base}
        stateCountryMap={{ CA: "US", CN_GD: "CN", DE_BY: "DE" }}
        stateSupply={{ CA: 50, CN_GD: 20, DE_BY: 15 }}
        stateDemand={{ CA: 40, CN_GD: 30, DE_BY: 10 }}
        countryTotals={{
          US: { supply: 50, demand: 40 },
          CN: { supply: 20, demand: 30 },
          DE: { supply: 15, demand: 10 },
        }}
      />
    );

    // Active country (US) region is visible immediately
    expect(screen.getByText("CA")).toBeTruthy();
    // Economy-only country regions are hidden by default
    expect(screen.queryByText("CN_GD")).toBeNull();
    expect(screen.queryByText("DE_BY")).toBeNull();

    const chinaBtn = screen.getByRole("button", { name: /China/ });
    const germanyBtn = screen.getByRole("button", { name: /Germany/ });
    expect(chinaBtn.getAttribute("aria-expanded")).toBe("false");
    expect(germanyBtn.getAttribute("aria-expanded")).toBe("false");

    // Opening China shows only China's regions, keeping Germany collapsed
    fireEvent.click(chinaBtn);
    expect(chinaBtn.getAttribute("aria-expanded")).toBe("true");
    expect(germanyBtn.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByText("CN_GD")).toBeTruthy();
    expect(screen.queryByText("DE_BY")).toBeNull();

    // Closing China hides its regions again
    fireEvent.click(chinaBtn);
    expect(chinaBtn.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("CN_GD")).toBeNull();
  });

  it("expands an economy-only country automatically when drilled into single-country view", () => {
    render(
      <RegionalBreakdown
        {...base}
        worldView={false}
        stateCountryMap={{ AT_VIE: "AT" }}
        stateSupply={{ AT_VIE: 2 }}
        stateDemand={{ AT_VIE: 3 }}
        countryTotals={{ AT: { supply: 5, demand: 8 } }}
      />
    );
    expect(screen.getByText("Austria")).toBeTruthy();
    expect(screen.getByText("Other national volume")).toBeTruthy();
    expect(screen.getByText("Country total")).toBeTruthy();
  });

  it("shows no other-countries section when only enabled countries are present", () => {
    render(<RegionalBreakdown {...base} />);
    expect(screen.queryByText(/Other countries/)).toBeNull();
  });
});

describe("government purchases", () => {
  it("distinguishes unavailable data from settled government purchases", () => {
    const { rerender } = render(<RegionalBreakdown {...base} showGovernmentPurchases />);
    expect(screen.getByText(/unavailable for this turn/)).toBeTruthy();
    rerender(
      <RegionalBreakdown
        {...base}
        showGovernmentPurchases
        governmentPurchases={{ turn: 8, byState: { CA: 3 }, unlocated: 2, otherRegional: 0 }}
      />
    );
    expect(screen.getByText(/Government purchases by regional market, turn 8/)).toBeTruthy();
    expect(screen.getByText(/Government bought 3/)).toBeTruthy();
    expect(screen.getByText(/National or unlocated markets: 2/)).toBeTruthy();
  });
});

describe("regional rows add up to the country total", () => {
  it("shown regions, hidden regions and country-wide buyers and sellers sum to the total", () => {
    const stateSupply = { CA: 50, TX: 30, NY: 10 };
    const stateDemand = { CA: 40, TX: 35, NY: 20 };
    const total = { supply: 100, demand: 120 }; // 10 and 25 placed in no region
    const rows = regionFooterRows({
      ids: ["CA", "TX", "NY"],
      visible: ["CA", "TX"],
      stateSupply,
      stateDemand,
      total,
    });
    const listed = rows.filter((r) => r.key !== "total");
    const supply = 50 + 30 + listed.reduce((n, r) => n + r.supply, 0);
    const demand = 40 + 35 + listed.reduce((n, r) => n + r.demand, 0);
    expect(supply).toBeCloseTo(total.supply, 9);
    expect(demand).toBeCloseTo(total.demand, 9);
    expect(rows.map((r) => r.key)).toEqual(["hidden", "countryWide", "total"]);
  });
});
