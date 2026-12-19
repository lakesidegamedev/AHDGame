/**
 * @vitest-environment happy-dom
 */
import { fireEvent, render as renderView, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../../../messages/en/corporations.json";
import { describe, expect, it, vi } from "vitest";
import type { Margins, PlantsData } from "../types";
import MarketMoneyPanel from "./MarketMoneyPanel";

function render(view: ReactElement) {
  return renderView(
    <NextIntlClientProvider locale="en" messages={messages}>
      {view}
    </NextIntlClientProvider>
  );
}

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (value: number) => `M${Math.round(value)}`,
    formatPrice: (value: number) => `M${value}`,
    toInternalFrom: (value: number) => value,
  }),
}));

const plants = {
  producedUnits: 10_576,
  soldUnits: 6_944,
  unsoldUnits: 3_632,
  demandGapUnits: 0,
  fillRate: 0.66,
  pnl: {
    revenueAnchor: 895_000,
    inputsAnchor: 16_900,
    labourAnchor: 217_000,
    upkeepAnchor: 4_800,
    complianceAnchor: 0,
    otherOperatingAnchor: 569_000,
    growthAndBuildAnchor: 0,
    profitAnchor: 87_700,
    financialEventsAnchor: 0,
    avgSalePriceAnchor: 128.94,
    profitPerUnitAnchor: 8.3,
  },
  truth: {
    soldFraction: 0.66,
    soldByCommodity: [],
    receivedPerUnitAnchor: 84.66,
    costPerUnitAnchor: 76.36,
    fillAdjustedMarginPct: 9.8,
    breakEven: { status: "profitable_now", turns: null },
  },
} as unknown as PlantsData;

describe("MarketMoneyPanel period switcher, profit bridge, and reconciliation", () => {
  it("defaults to Per turn, switches cleanly to Daily and Annual, and keeps SOE remittance", () => {
    render(
      <MarketMoneyPanel
        plants={plants}
        sectorType="manufacturing"
        financials={null}
        corporation={{ _id: "natcorp-1", name: "VEB Kombinat", isStateOwned: true }}
      />
    );

    expect(screen.getByText("Average per unit produced")).toBeTruthy();
    expect(screen.getByText("Total revenue (per turn)")).toBeTruthy();
    expect(screen.getByTestId("operating-profit-value").textContent).toBe(
      `M${Math.round(87_700 / 24)}/turn`
    );

    fireEvent.click(screen.getByRole("tab", { name: "Daily" }));
    expect(screen.getByText("Total revenue (per day)")).toBeTruthy();
    expect(screen.getByTestId("operating-profit-value").textContent).toBe("M87700/day");

    fireEvent.click(screen.getByRole("tab", { name: "Annual" }));
    expect(screen.getByText("Total revenue (per year)")).toBeTruthy();
    expect(screen.getByTestId("operating-profit-value").textContent).toBe("M175400/yr");

    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText("Total revenue / turn (1 hour)")).toBeTruthy();
    expect(screen.getByText("Total revenue / game year (48 turns)")).toBeTruthy();
    expect(screen.getByText("From sector profit to the national budget")).toBeTruthy();

    const link = screen.getByRole("link", { name: "See corporation budget flow" });
    expect(link.getAttribute("href")).toBe("/corporation/natcorp-1?tab=overview");
  });

  it("reconciles Operating profit + Government subsidy = Total cash profit and adds own-site memo", () => {
    const withBridge = {
      ...plants,
      settledOffer: { turn: 529, offered: 4000, sold: 1800, ownSites: 2200, unsold: 0 },
      pnl: {
        ...plants.pnl,
        revenueAnchor: 240_000,
        inputsAnchor: 24_000,
        labourAnchor: 24_000,
        upkeepAnchor: 0,
        complianceAnchor: 0,
        otherOperatingAnchor: 0,
        growthAndBuildAnchor: 0,
        profitAnchor: 192_000,
        subsidyReceivedAnchor: 48_000,
        ownSiteMemoAnchor: 72_000,
      },
    } as unknown as PlantsData;

    render(
      <MarketMoneyPanel
        plants={withBridge}
        sectorType="logistics"
        financials={null}
        corporation={{ _id: "corp-1", name: "Ben Harrison Inc" }}
      />
    );

    // Per turn = daily / 24: Op profit = 8000, Subsidy = 2000 => Cash profit = 10000;
    // + Own-site memo = 3000 => Total value incl. internal supply = 13000.
    expect(screen.getByText("Turn 529")).toBeTruthy();
    expect(screen.getByTestId("operating-profit-value").textContent).toBe("M8000/turn");
    expect(screen.getByTestId("subsidy-received-value").textContent).toBe("+ M2000/turn");
    expect(screen.getByTestId("total-cash-profit-value").textContent).toBe("M10000/turn");
    expect(screen.getByTestId("own-site-memo-value").textContent).toBe("+ M3000/turn");
    expect(screen.getByTestId("total-value-memo").textContent).toBe("M13000/turn");
  });

  it("docks the collapsed 3-channel SiteModifiersDrawer inside Market & money when margins are provided", () => {
    const margins = {
      base: 20,
      unemploymentModifier: 0,
      gridReliabilityModifier: 1,
      corruptionModifier: 0,
      workforceSkillModifier: null,
      crimeRateModifier: null,
      broadbandModifier: null,
      roadConditionModifier: null,
      carbonEmissionsModifier: null,
      costOfLivingModifier: null,
      commodityModifier: 0,
      homeLocationModifier: 0,
      stateSectorSpecializationModifier: 0,
      sectorTypeMatchModifier: -1.5,
      sprawlModifier: 0,
      inflationModifier: 0,
      debtToGdpModifier: 0,
      deficitToGdpModifier: 0,
      typeSwitchModifier: 0,
      strategyTransitionModifier: 0,
      foreignTariffModifier: 0,
      domesticTariffMalus: 0,
      subsidyModifier: 0,
      dominanceMarginPenalty: 0,
      dominanceRegulatoryBurdenPp: 0,
      sustainedNegativeProductionPenalty: 0,
      stateMetricsModifier: 5.3,
      effective: 76.4,
    } as unknown as Margins;

    render(
      <MarketMoneyPanel
        plants={plants}
        sectorType="logistics"
        financials={null}
        margins={margins}
        stateName="California"
        corporation={{ _id: "corp-1", name: "Ben Harrison Inc" }}
      />
    );

    const drawerBtn = screen.getByRole("button", { name: /Site modifiers & local conditions/i });
    expect(drawerBtn.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(drawerBtn);
    expect(screen.getByText("State conditions (California)")).toBeTruthy();
  });
});

describe("signed cost lines", () => {
  const newsroom = {
    producedUnits: 1_000,
    soldUnits: 900,
    unsoldUnits: 100,
    demandGapUnits: 0,
    fillRate: 0.9,
    pnl: {
      revenueAnchor: 321_760,
      inputsAnchor: 12_400,
      labourAnchor: 70_562,
      upkeepAnchor: 0,
      complianceAnchor: 0,
      otherOperatingAnchor: -46_378,
      growthAndBuildAnchor: 0,
      profitAnchor: 285_176,
      financialEventsAnchor: 0,
      avgSalePriceAnchor: 4.43,
      profitPerUnitAnchor: 285.18,
    },
    truth: null,
  } as never;

  it("renders a negative running-cost line as a credit and totals the real bill in Daily view", () => {
    render(
      <MarketMoneyPanel
        plants={newsroom}
        sectorType="media"
        financials={null}
        corporation={{ _id: "corp-1", name: "Lockheed Commerce" }}
      />
    );

    fireEvent.click(screen.getByRole("tab", { name: "Daily" }));
    expect(screen.getAllByText("+ M46378")).toHaveLength(2);
    expect(screen.queryByText("− M-46378")).toBeNull();
    expect(screen.getByText("− M70562")).toBeTruthy();
    expect(screen.getByText("Gross costs")).toBeTruthy();
    expect(screen.getByText("− M82962")).toBeTruthy();
    expect(screen.getByText("Credits against costs")).toBeTruthy();
    expect(screen.getByText("Net costs after credits")).toBeTruthy();
    expect(screen.getByText("− M36584")).toBeTruthy();
    expect(screen.getByTestId("operating-profit-value").textContent).toBe("M285176/day");
  });
});

describe("running costs split into named lines", () => {
  it("names the overhead credit instead of hiding it in other running costs", () => {
    const split = {
      ...(plants as unknown as { pnl: object }).pnl,
      otherOperatingAnchor: -22_000,
      otherBreakdown: {
        overheadAnchor: -30_000,
        inventoryCarryAnchor: 5_000,
        eventsAnchor: 3_000,
        remainderAnchor: 0,
      },
    };
    render(
      <MarketMoneyPanel
        plants={{ ...plants, pnl: split } as unknown as PlantsData}
        sectorType="manufacturing"
        financials={null}
        corporation={{ _id: "corp-1", name: "Test Company" }}
      />
    );
    fireEvent.click(screen.getByRole("tab", { name: "Daily" }));
    expect(screen.getByText("Overhead credit")).toBeTruthy();
    expect(screen.getAllByText("+ M30000")).toHaveLength(2);
    expect(screen.getByText("Stock carrying cost")).toBeTruthy();
    expect(screen.getByText("Crisis and disaster losses")).toBeTruthy();
  });
});

describe("funded turn running costs", () => {
  it("itemises the funded plug into named lines with no unexplained line left", () => {
    const split = {
      ...(plants as unknown as { pnl: object }).pnl,
      otherOperatingAnchor: 17_200,
      otherBreakdown: {
        overheadAnchor: 0,
        inventoryCarryAnchor: 0,
        eventsAnchor: 0,
        siteRunningAnchor: 9_000,
        minorInputPremiumAnchor: 800,
        inventoryWriteOffAnchor: 400,
        managementOverheadAnchor: 7_000,
        managementOverheadRecorded: true,
        remainderAnchor: 0,
      },
    };
    render(
      <MarketMoneyPanel
        plants={{ ...plants, pnl: split } as unknown as PlantsData}
        sectorType="manufacturing"
        financials={null}
        corporation={{ _id: "corp-1", name: "Test Company" }}
      />
    );
    expect(screen.getByText("Site running costs")).toBeTruthy();
    expect(screen.getByText("Premium for missing minor inputs")).toBeTruthy();
    expect(screen.getByText("Unused inputs written off")).toBeTruthy();
    expect(screen.getByText("Management overhead (company size cost)")).toBeTruthy();
    expect(screen.queryByText("Rounding and other small items")).toBeNull();
  });
});

describe("freight class explanation", () => {
  it("names the limiting class and explains shared freight capacity", () => {
    const specialLimited = {
      ...(plants as unknown as Record<string, unknown>),
      truth: {
        soldFraction: 0.66,
        soldByCommodity: [],
        receivedPerUnitAnchor: 84.66,
        costPerUnitAnchor: 76.36,
        fillAdjustedMarginPct: 9.8,
        breakEven: { status: "profitable_now", turns: null },
        deliveryLimitedFraction: 0.3,
        deliveryLimitedFreightClass: "special",
      },
    } as never;

    render(
      <MarketMoneyPanel
        plants={specialLimited}
        sectorType="retail"
        financials={null}
        corporation={{ _id: "corp-1", name: "Illinois Retail" }}
      />
    );

    expect(screen.getByText(/Special freight limited/)).toBeTruthy();
    expect(screen.getByText(/three times as much shared freight capacity/)).toBeTruthy();
  });
});

it("shows the internal input credit as a named signed line in the plant account", () => {
  render(
    <MarketMoneyPanel
      plants={{
        ...plants,
        pnl: {
          ...plants.pnl,
          internalSupplyDiscountAnchor: -240,
          profitAnchor: plants.pnl.profitAnchor + 240,
        },
      }}
      sectorType="manufacturing"
      financials={null}
      corporation={{ _id: "fixture", name: "Synthetic producer" }}
    />
  );
  fireEvent.click(screen.getByRole("tab", { name: "Daily" }));
  expect(screen.getByText("Internal supply credit")).toBeTruthy();
  expect(screen.getAllByText("+ M240")).toHaveLength(2);
  expect(screen.getByTestId("operating-profit-value").textContent).toBe("M87940/day");
});

it("reports unfilled paid orders when this site sold nothing and has zero build room", () => {
  render(
    <MarketMoneyPanel
      plants={{
        ...plants,
        settledOffer: { turn: 392, offered: 13.241, sold: 0, ownSites: 0, unsold: 13.241 },
        buildDemand: [
          {
            commodity: "real_estate_services",
            scope: "regional",
            funded: 10.6467,
            delivered: 0,
            unmet: 10.6467,
            capacityUnits: 0,
          },
        ],
      }}
      sectorType="real_estate"
      financials={null}
      corporation={{ _id: "fixture", name: "Synthetic producer" }}
    />
  );
  expect(screen.getByText(/Paid orders went unfilled/)).toBeTruthy();
  expect(screen.queryByText(/oversupplied|buyers took all they needed/)).toBeNull();
});

it("names own-site charges and identifies allocated income already included in revenue", () => {
  render(
    <MarketMoneyPanel
      plants={{
        ...plants,
        pnl: { ...plants.pnl, internalSupplyIncomeAnchor: 100, internalSupplyChargeAnchor: 50 },
      }}
      sectorType="manufacturing"
      financials={null}
      corporation={{ _id: "fixture", name: "Synthetic producer" }}
    />
  );
  expect(screen.getByText("Included: income from your sites")).toBeTruthy();
  expect(screen.getByText("Charges from your sites")).toBeTruthy();
});

it("shows group supply rebates as a credit on buyer operating costs and a deduction on seller revenue", () => {
  const { unmount } = render(
    <MarketMoneyPanel
      plants={{
        ...plants,
        pnl: {
          ...plants.pnl,
          revenueAnchor: 48_000,
          inputsAnchor: 24_000,
          groupSupplyRebateReceivedAnchor: 24_000,
          labourAnchor: 4_800,
          upkeepAnchor: 0,
          complianceAnchor: 0,
          otherOperatingAnchor: 0,
          growthAndBuildAnchor: 0,
          profitAnchor: 43_200,
        },
      }}
      sectorType="manufacturing"
      financials={null}
      corporation={{ _id: "fixture", name: "Subsidiary Buyer" }}
    />
  );
  expect(screen.getByText("Group supply rebate")).toBeTruthy();
  expect(screen.getByText("Net costs after credits")).toBeTruthy();
  unmount();

  render(
    <MarketMoneyPanel
      plants={{
        ...plants,
        pnl: {
          ...plants.pnl,
          revenueAnchor: 0,
          groupSupplyRebatePaidAnchor: 24_000,
          inputsAnchor: 0,
          labourAnchor: 2_400,
          upkeepAnchor: 0,
          complianceAnchor: 0,
          otherOperatingAnchor: 0,
          growthAndBuildAnchor: 0,
          profitAnchor: -2_400,
        },
      }}
      sectorType="extraction"
      financials={null}
      corporation={{ _id: "fixture", name: "Subsidiary Seller" }}
    />
  );
  expect(screen.getByText("Sales to buyers")).toBeTruthy();
  expect(screen.getByText("Group supply rebate (paid)")).toBeTruthy();
  expect(screen.getByText("M1000")).toBeTruthy();
  expect(screen.getByText("− M1000")).toBeTruthy();
});

it("shows a free supplier's own-site deliveries in the memo bridge, not as revenue", () => {
  render(
    <MarketMoneyPanel
      plants={{ ...plants, pnl: { ...plants.pnl, ownSiteMemoAnchor: 4_800 } }}
      sectorType="manufacturing"
      financials={null}
      corporation={{ _id: "fixture", name: "Synthetic producer" }}
    />
  );
  fireEvent.click(screen.getByRole("tab", { name: "Daily" }));
  expect(screen.getByTestId("own-site-memo-value").textContent).toBe("+ M4800/day");
  expect(screen.getByText("M895000")).toBeTruthy();
});

it("shows no memo block when nothing was sent free", () => {
  render(
    <MarketMoneyPanel
      plants={plants}
      sectorType="manufacturing"
      financials={null}
      corporation={{ _id: "fixture", name: "Synthetic producer" }}
    />
  );
  expect(screen.queryByTestId("internal-supply-bridge")).toBeNull();
});

describe("MarketMoneyPanel unsold note on a mixed-output site", () => {
  it("names the unsold product instead of calling the whole market oversupplied", () => {
    const { container } = render(
      <MarketMoneyPanel
        plants={{ ...plants, truth: { ...plants.truth!, soldFraction: 0.45 } } as PlantsData}
        sectorType="technology"
        financials={null}
        corporation={{ _id: "corp-1", name: "Campus Co" }}
        outputCount={2}
        outputs={[
          { label: "Electronics & Semiconductors", soldFraction: 0.98 },
          { label: "Software & IT Services", soldFraction: 0.1 },
        ]}
      />
    );
    expect(container.textContent).toContain("Most of it was Software & IT Services (10% sold)");
    expect(container.textContent).toContain("Electronics & Semiconductors (98% sold) found buyers");
    expect(container.textContent).not.toContain("oversupplied");
  });
});

it("shows unavailable recorded tax assessments without inventing zero payments", () => {
  render(
    <MarketMoneyPanel
      plants={plants}
      sectorType="manufacturing"
      corporation={{ _id: "corp", name: "Test Company" }}
      financials={
        {
          corpOverheadShare: null,
          taxableIncome: null,
          federalTaxApprox: null,
          stateTaxApprox: null,
          federalTaxRate: 20,
          stateTaxRate: 10,
          taxAssessmentTurn: null,
        } as never
      }
    />
  );
  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  expect(screen.getByText("Income tax assessment turn")).toBeTruthy();
  expect(screen.getByText("Federal tax assessed (20%)")).toBeTruthy();
  expect(screen.getAllByText("n/a").length).toBeGreaterThanOrEqual(5);
  expect(screen.queryByText("Mnull")).toBeNull();
});

describe("MarketMoneyPanel unsold reason and pricing shortcut", () => {
  it("explains an above-market ask on Overview and links to pricing", () => {
    const onOpenPricing = vi.fn();
    const { container } = render(
      <MarketMoneyPanel
        plants={plants}
        sectorType="manufacturing"
        financials={null}
        corporation={{ _id: "corp-1", name: "Ohio Bell" }}
        outputs={[
          {
            label: "Network Services",
            soldFraction: 0.06,
            unsold: {
              reason: "ask_above_market",
              unsoldShare: 0.94,
              askUnitPrice: 27687,
              marketUnitPrice: 24788,
            },
          },
        ]}
        onOpenPricing={onOpenPricing}
      />
    );
    expect(container.textContent).toContain("94% of your Network Services went unsold last turn.");
    expect(container.textContent).toContain(
      "You asked M27687, but buyers in this market paid M24788 on average"
    );
    fireEvent.click(screen.getByRole("button", { name: "Adjust your pricing" }));
    expect(onOpenPricing).toHaveBeenCalledTimes(1);
  });
});
