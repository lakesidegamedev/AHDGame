// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import TopProducersConsumers from "./TopProducersConsumers";
import type { FundedCountryMarket } from "@/lib/market/producerMarket/fundedCountryViewRules";

vi.mock("@/contexts/RegisteredCountriesContext", () => ({
  useCountryDisplayName: () => (id: string) =>
    ({ US: "United States", RU: "Russia", CN: "China" })[id] ?? id,
}));
vi.mock("@/components/CountryFlag", () => ({ CountryFlag: () => null }));

const otherDemand = {
  name: "Other demand (including marketing)",
  type: "system" as const,
  units: 80,
  description: "Global residual, not per-company marketing attribution.",
};

afterEach(cleanup);

describe("TopProducersConsumers ranked by order of magnitude", () => {
  const usBook: FundedCountryMarket = {
    supply: 100,
    demand: 140,
    spilloverRequested: 0,
    filled: 100,
    funded: 140,
    imports: 0,
    exports: 0,
    supplyBy: { company: 90, wideEconomy: 10 },
    demandBy: { company: 40, households: 90, publicBuyer: 10 },
  };
  const ruBook: FundedCountryMarket = {
    supply: 50,
    demand: 60,
    spilloverRequested: 0,
    filled: 50,
    funded: 60,
    imports: 0,
    exports: 0,
    supplyBy: { company: 50 },
    demandBy: { company: 20, households: 40 },
  };
  const worldMarket: FundedCountryMarket = {
    supply: 150,
    demand: 200,
    spilloverRequested: 0,
    filled: 150,
    funded: 200,
    imports: 0,
    exports: 0,
    supplyBy: { company: 140, wideEconomy: 10 },
    demandBy: { company: 60, households: 130, publicBuyer: 10 },
  };

  it("interleaves households by country with companies by volume and supports All/Households/Companies filtering", () => {
    render(
      <TopProducersConsumers
        topProducers={[{ corpId: "p1", name: "Alpha Farms", units: 140 }]}
        topConsumers={[{ corpId: "c1", name: "Big Food Co", units: 60 }]}
        syntheticDemandSources={[]}
        unit="tons"
        commodity="food"
        market={worldMarket}
        fundedCountryBooks={{ US: usBook, RU: ruBook }}
        settled
      />
    );

    // Order in Top consumers: United States Households (90), Big Food Co (60), Russia Households (40), United States Government (10)
    const usHh = screen.getByText("United States Households");
    const corp = screen.getByText("Big Food Co");
    const ruHh = screen.getByText("Russia Households");
    const usGov = screen.getByText("United States Government");
    expect(usHh.compareDocumentPosition(corp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(corp.compareDocumentPosition(ruHh) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ruHh.compareDocumentPosition(usGov) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // No redundant list-totals footer or word-salad essays
    expect(screen.queryByTestId("list-totals")).toBeNull();
    expect(screen.queryByText(/Governments do not buy/)).toBeNull();

    // Filter to Companies only
    fireEvent.click(screen.getByRole("button", { name: "Companies" }));
    expect(screen.getByText("Big Food Co")).toBeTruthy();
    expect(screen.queryByText("United States Households")).toBeNull();

    // Filter to Households only
    fireEvent.click(screen.getByRole("button", { name: "Households" }));
    expect(screen.getByText("United States Households")).toBeTruthy();
    expect(screen.getByText("Russia Households")).toBeTruthy();
    expect(screen.queryByText("Big Food Co")).toBeNull();
  });
});

describe("advertising consumer display", () => {
  it("shows the residual even when there are no plant consumers", () => {
    render(
      <TopProducersConsumers
        topProducers={[]}
        topConsumers={[]}
        syntheticDemandSources={[otherDemand]}
        unit="campaigns"
        commodity="advertising"
      />
    );

    expect(screen.getByText(otherDemand.name)).toBeTruthy();
    expect(screen.getAllByText("80 campaigns").length).toBeGreaterThanOrEqual(1);
  });

  it("preserves plant-only consumer volumes", () => {
    render(
      <TopProducersConsumers
        topProducers={[]}
        topConsumers={[{ corpId: "retailer", name: "Retailer", units: 20 }]}
        syntheticDemandSources={[]}
        unit="campaigns"
        commodity="advertising"
        marketLabel="UK Market"
      />
    );

    expect(screen.getAllByText("20 campaigns").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Plant inputs only/i)).toBeTruthy();
  });
});

describe("marketing budget list", () => {
  it("renders and paginates budgets independently of plant demand", () => {
    const rows = Array.from({ length: 11 }, (_, i) => ({
      corpId: String(i),
      name: "Advertiser " + i,
      sequentialId: 100 + i,
      dailyBudgetAnchor: 1000 - i,
    }));
    const { rerender } = render(
      <TopProducersConsumers
        topProducers={[]}
        topConsumers={[]}
        syntheticDemandSources={[]}
        unit="campaigns"
        commodity="advertising"
        marketingBudgets={rows}
        marketLabel="UK Market"
      />
    );
    expect(screen.getByText("Marketing budgets by company")).toBeTruthy();
    expect(screen.getByText("Advertiser 0").closest("a")?.getAttribute("href")).toBe(
      "/corporation/100"
    );
    expect(screen.getByText("₳1,000 per day (24 turns)")).toBeTruthy();
    expect(screen.queryByText("Advertiser 10")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Advertiser 10")).toBeTruthy();
    expect(screen.queryByText("Advertiser 0")).toBeNull();
    rerender(
      <TopProducersConsumers
        topProducers={[]}
        topConsumers={[]}
        syntheticDemandSources={[]}
        unit="campaigns"
        commodity="advertising"
        marketingBudgets={rows.slice(0, 1)}
        marketLabel="US Market"
      />
    );
    expect(screen.getByText("Advertiser 0")).toBeTruthy();
  });

  it("shows an empty message only for a loaded advertising budget list", () => {
    const { rerender } = render(
      <TopProducersConsumers
        topProducers={[]}
        topConsumers={[]}
        syntheticDemandSources={[]}
        unit="campaigns"
        commodity="advertising"
        marketingBudgets={[]}
      />
    );
    expect(screen.getByText(/No companies with positive marketing budgets/)).toBeTruthy();
    rerender(
      <TopProducersConsumers
        topProducers={[]}
        topConsumers={[]}
        syntheticDemandSources={[]}
        unit="tonnes"
        commodity="steel"
        marketingBudgets={[]}
      />
    );
    expect(screen.queryByText("Marketing budgets by company")).toBeNull();
  });
});

describe("producer list basis caption", () => {
  const producer = { corpId: "miner", name: "Miner One", units: 1200 };

  it("says mining figures are production capacity and hides the market total chip when unsettled", () => {
    render(
      <TopProducersConsumers
        topProducers={[producer]}
        topConsumers={[]}
        syntheticDemandSources={[]}
        unit="tonnes"
        commodity="iron"
      />
    );
    expect(screen.getByText("Production capacity · share of listed companies")).toBeTruthy();
    expect(screen.getAllByText(/1\.2K tonnes/)).toHaveLength(1);
  });

  it("uses estimated output for manufactured goods when not settled", () => {
    render(
      <TopProducersConsumers
        topProducers={[producer]}
        topConsumers={[]}
        syntheticDemandSources={[]}
        unit="tonnes"
        commodity="steel"
      />
    );
    expect(screen.getByText("Estimated output · share of listed companies")).toBeTruthy();
  });
});
