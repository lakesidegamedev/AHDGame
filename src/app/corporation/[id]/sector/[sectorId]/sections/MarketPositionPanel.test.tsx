/**
 * @vitest-environment happy-dom
 */
import { fireEvent, render as renderView, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../../../messages/en/corporations.json";
import { describe, expect, it, vi } from "vitest";
import MarketPositionPanel from "./MarketPositionPanel";
import type { Market, SectorData, CorporationRef } from "../types";

function render(view: ReactElement) {
  return renderView(
    <NextIntlClientProvider locale="en" messages={messages}>
      {view}
    </NextIntlClientProvider>
  );
}

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (value: number) => `M${value}`,
    formatAmountChip: (value: number) => `M${value}`,
    toInternalFrom: (value: number) => value,
  }),
}));

vi.mock("@/components/Tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const sector = {
  sectorType: "technology",
  sectorLabel: "Technology",
  stateName: "California",
  countryId: "US",
} as unknown as SectorData;

const corporation = {
  name: "The Money Printer",
  brandColor: "#3b82f6",
  liquidCurrencyCode: "USD",
} as unknown as CorporationRef;

/** One NPP rival, shaped like the payload. */
const npp = (name: string, share: number) => ({
  corporationName: name,
  corporationId: name.toLowerCase().replace(/\s/g, "-"),
  marketShare: share,
  revenue: 1000,
  isNpp: true,
});

const player = (name: string, share: number) => ({
  corporationName: name,
  corporationId: name.toLowerCase().replace(/\s/g, "-"),
  marketShare: share,
  revenue: 1000,
  isNpp: false,
});

function makeMarket(competitors: Market["competitors"]): Market {
  return {
    totalMarket: 104_000 * 24,
    marketShare: 5.7,
    competitors,
  } as Market;
}

function renderPanel(competitors: Market["competitors"]) {
  return render(
    <MarketPositionPanel
      market={makeMarket(competitors)}
      sector={sector}
      corporation={corporation}
      financials={null}
    />
  );
}

describe("MarketPositionPanel NPP grouping", () => {
  it("shows conservative measured build room rather than weighted output appetite", () => {
    render(
      <MarketPositionPanel
        market={makeMarket([])}
        sector={sector}
        corporation={corporation}
        financials={null}
        room={{ demandGapUnits: 8000, measuredDemandGapUnits: 123 * 25 }}
      />
    );
    expect(screen.getByText("Room to build (paid orders)")).toBeTruthy();
    // 3,075 units of measured demand at 625 units a plant: about 4 new plants.
    const room = screen.getByText(/^about 4 /);
    expect(room.getAttribute("title")).toBe("Room for 3,075 units/day of new capacity");
    expect(screen.queryByText(/320/)).toBeNull();
  });

  it("names products with waiting buyers when a covered product zeroes the full-mix count", () => {
    render(
      <MarketPositionPanel
        market={makeMarket([])}
        sector={sector}
        corporation={corporation}
        financials={null}
        room={{
          demandGapUnits: 8000,
          measuredDemandGapUnits: 0,
          unitsPerFacility: 25,
          buildDemand: [
            {
              commodity: "electronics",
              scope: "national",
              funded: 1000,
              delivered: 400,
              unmet: 600,
              capacityUnits: 300,
            },
            {
              commodity: "software",
              scope: "national",
              funded: 500,
              delivered: 500,
              unmet: 0,
              capacityUnits: 0,
            },
          ],
        }}
      />
    );
    expect(
      screen.getByText("Buyers waiting for Electronics & Semiconductors").getAttribute("title")
    ).toBe("Room for 0 units/day of new capacity");
    expect(screen.queryByText(/^about 0 /)).toBeNull();
  });

  it("does not present missing measured capacity as zero or as weighted demand", () => {
    render(
      <MarketPositionPanel
        market={makeMarket([])}
        sector={sector}
        corporation={corporation}
        financials={null}
        room={{ demandGapUnits: 8000, measuredDemandGapUnits: null }}
      />
    );
    expect(screen.getByText("Estimate unavailable")).toBeTruthy();
    expect(screen.queryByText("8,000 units")).toBeNull();
  });

  it("shows unfilled paid orders even when the gap is smaller than a whole site", () => {
    render(
      <MarketPositionPanel
        market={makeMarket([])}
        sector={sector}
        corporation={corporation}
        financials={null}
        room={{
          measuredDemandGapUnits: 4,
          unitsPerFacility: 25,
          buildDemand: [
            {
              commodity: "electronics",
              scope: "national",
              funded: 100,
              delivered: 95,
              unmet: 5,
              capacityUnits: 4,
            },
          ],
        }}
      />
    );
    expect(screen.getByText("Unfilled paid orders")).toBeTruthy();
    expect(screen.queryByText("No buyers waiting")).toBeNull();
  });

  it("collapses the NPP field into one row and keeps its corps off screen", () => {
    renderPanel([
      npp("Atlas Mining", 5.56),
      npp("Prime Shipping", 5.68),
      npp("Drive Vehicles", 5.14),
    ]);

    expect(screen.getByText("NPP field")).toBeTruthy();
    expect(screen.getByText("(3 corps)")).toBeTruthy();
    // The whole point: seventeen near-equal rows no longer bury everything else.
    expect(screen.queryByText("Atlas Mining")).toBeNull();
  });

  it("shows the NPP field's combined share, not a per-corp figure", () => {
    renderPanel([npp("Atlas Mining", 5.56), npp("Prime Shipping", 5.68)]);
    expect(screen.getByText("11.2%")).toBeTruthy();
  });

  it("sums shares without leaking a float onto the screen", () => {
    // Per-corp percentages arrive already rounded, so the sum of rounded parts
    // can land on 16.919999999999998.
    renderPanel([npp("A", 5.56), npp("B", 5.68), npp("C", 5.68)]);
    expect(screen.getByText("16.9%")).toBeTruthy();
  });

  it("reveals the NPP roster on expand, and hides it again", () => {
    renderPanel([npp("Atlas Mining", 5.56)]);
    const toggle = screen.getByRole("button", { name: /NPP field/ });

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Atlas Mining")).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.queryByText("Atlas Mining")).toBeNull();
  });

  it("lists player rivals directly, never inside the collapsed group", () => {
    renderPanel([npp("Atlas Mining", 5.5), player("Rival Holdings", 8.2)]);
    // Visible without expanding anything.
    expect(screen.getByText("Rival Holdings")).toBeTruthy();
    expect(screen.queryByText("Atlas Mining")).toBeNull();
  });

  it("renders no NPP group at all when every rival is a player", () => {
    renderPanel([player("Rival Holdings", 8.2), player("Second Player Co", 4.1)]);
    expect(screen.queryByText("NPP field")).toBeNull();
    expect(screen.getByText("Rival Holdings")).toBeTruthy();
    expect(screen.getByText("Second Player Co")).toBeTruthy();
  });

  it("treats a payload with no isNpp flag as all-player, exactly as before", () => {
    // Rolling deploy: a response served by the previous API build carries no
    // flag. The panel must render the old way rather than folding every rival
    // into an NPP group nobody can see into.
    render(
      <MarketPositionPanel
        market={makeMarket([
          { corporationName: "Legacy Co", corporationId: "legacy", marketShare: 9, revenue: 1 },
        ] as Market["competitors"])}
        sector={sector}
        corporation={corporation}
        financials={null}
      />
    );
    expect(screen.queryByText("NPP field")).toBeNull();
    expect(screen.getByText("Legacy Co")).toBeTruthy();
  });

  it("names the singular NPP holder rather than saying '1 corps'", () => {
    renderPanel([npp("Atlas Mining", 5.56)]);
    expect(screen.getByText("(1 corp)")).toBeTruthy();
  });

  it("shows unfilled regional orders when the sector itself has zero room", () => {
    render(
      <MarketPositionPanel
        market={makeMarket([])}
        sector={sector}
        corporation={corporation}
        financials={null}
        room={{
          measuredDemandGapUnits: 0,
          roomHeldByOwnIdle: true,
          unitsPerFacility: 5,
          buildDemand: [
            {
              commodity: "real_estate_services",
              scope: "regional",
              funded: 24,
              delivered: 0,
              unmet: 24,
              capacityUnits: 10,
            },
          ],
        }}
      />
    );
    expect(screen.getByText("Unfilled paid orders").getAttribute("title")).toBe(
      "Room for 0 units/day of new capacity"
    );
  });
});

describe("MarketPositionPanel zero total market explanation", () => {
  it("explains 0 total market and 0% share in compact Overview mode when paid orders went unfilled", () => {
    render(
      <MarketPositionPanel
        market={{ ...makeMarket([]), totalMarket: 0, marketShare: 0 }}
        corporation={corporation}
        sector={sector}
        financials={null}
        compact
        room={{
          demandGapUnits: 0,
          buildDemand: [
            {
              commodity: "real_estate_services",
              scope: "regional",
              funded: 354,
              delivered: 0,
              unmet: 354,
              capacityUnits: 0,
            },
          ],
        }}
      />
    );
    const note = screen.getByTestId("market-zero-note").textContent ?? "";
    expect(note).toContain("Total market measures producer revenue");
    expect(note).toContain("Paid orders went unfilled");
    expect(note).toContain("Pricing posture");
  });

  it("explains a rounded zero total alongside a positive share and fully filled orders", () => {
    render(
      <MarketPositionPanel
        market={{ ...makeMarket([]), totalMarket: 0, marketShare: 25 }}
        corporation={corporation}
        sector={sector}
        financials={null}
        room={{
          demandGapUnits: 0,
          buildDemand: [
            {
              commodity: "healthcare_services",
              scope: "regional",
              funded: 100,
              delivered: 100,
              unmet: 0,
              capacityUnits: 0,
            },
          ],
        }}
      />
    );
    const note = screen.getByTestId("market-zero-note").textContent ?? "";
    expect(screen.getAllByText(/25(?:\.0)?%/).length).toBeGreaterThan(0);
    expect(note).toContain("rounds small amounts to zero");
    expect(note).not.toContain("share");
    expect(note).not.toContain("unfilled");
    expect(note).not.toContain("Pricing posture");
  });

  it("displays realized sector revenue so it reconciles with total market and share, plus Takeover risk", () => {
    render(
      <MarketPositionPanel
        market={{
          ...makeMarket([player("Monroe", 11.8), npp("Atlas", 4.2)]),
          totalMarket: 187_850_000 * 24,
          marketShare: 77.7,
          attackExposure: {
            rivalName: "Redwood Meridian",
            plantsAtRisk: 2059,
            plantCount: 19608,
            successProbability: 0.63,
          },
        }}
        sector={{ ...sector, sectorType: "logistics", sectorLabel: "Logistics" }}
        corporation={corporation}
        financials={{
          revenue: 19_400_000 * 24,
          realizedRevenue: 146_000_000 * 24,
          maintenance: 0,
          laborCost: 0,
          growthCost: 0,
          profit: 111_600_000 * 24,
          federalTaxRate: 20,
          stateTaxRate: 5,
          federalTaxApprox: null,
          stateTaxApprox: null,
          corpOverheadShare: null,
          taxableIncome: null,
        }}
      />
    );

    expect(screen.getByTestId("sector-market-revenue").textContent).toBe("M146000000/turn");
    expect(screen.getByText("63% · 2,059 depots")).toBeTruthy();
    expect(screen.getByText("Top rival: Redwood Meridian")).toBeTruthy();
  });

  it("deduplicates unserved demand notes when buildDemand contains multiple rows for the same commodity", () => {
    render(
      <MarketPositionPanel
        market={makeMarket([])}
        corporation={corporation}
        sector={sector}
        financials={null}
        compact
        supplies={[
          {
            commodity: "construction_services",
            settledSales: {
              produced: 100,
              offered: 100,
              sold: 80,
              ownSites: 0,
              unsold: 20,
              revenue: 8000,
              unservedBy: { buyer_budget: 20 },
            },
          },
        ]}
        room={{
          measuredDemandGapUnits: 0,
          buildDemand: [
            {
              commodity: "construction_services",
              scope: "regional",
              funded: 100,
              delivered: 80,
              unmet: 20,
              capacityUnits: 100,
            },
            {
              commodity: "construction_services",
              scope: "national",
              funded: 100,
              delivered: 80,
              unmet: 20,
              capacityUnits: 100,
            },
          ],
        }}
      />
    );

    expect(screen.getAllByText(/Construction Services:/).length).toBe(1);
  });

  it("flags concentrated supply when one rival holds at least half of the market", () => {
    renderPanel([player("Apex Telecom", 87), player("Small Rival", 7)]);
    const note = screen.getByTestId("market-dominant-rival-note");
    expect(note.textContent).toContain("Concentrated supply:");
    expect(note.textContent).toContain("Apex Telecom holds 87.0% of local supply");
  });
});
