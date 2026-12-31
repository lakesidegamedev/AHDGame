/** @vitest-environment happy-dom */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import FinancialsTab from "./FinancialsTab";
import type {
  CorporationDetail,
  Financials,
  FinancialFogMeta,
  SectorDetail,
} from "./CorporationPageTypes";
import { reconcileLastTurn } from "@/lib/corporations/rules/lastTurnReconciliation";
import messages from "../../../messages/en/corporations.json";

vi.mock("next-intl", () => ({
  useTranslations:
    () => (key: keyof typeof messages.corporations.arrears, values?: { turn: number }) =>
      messages.corporations.arrears[key].replace("{turn}", String(values?.turn ?? "")),
}));

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (n: number) => `M${Math.round(n)}`,
    toInternalFrom: (n: number, code: string) => (code === "CAD" ? n / 2 : n),
  }),
}));
vi.mock("./GroupOverviewCard", () => ({
  GroupOverviewCard: () => <div data-testid="group-overview-card">Group Overview</div>,
}));
vi.mock("@/contexts/RegisteredCountriesContext", () => ({
  useCountryDisplayName: () => (id: string) =>
    ({ US: "United States", UK: "United Kingdom", JP: "Japan" })[id] ?? id,
}));

const financials = {
  totalRevenue: 128000,
  maintenanceCosts: 65900,
  laborCosts: 10800,
  freightCosts: 77700,
  freightIncome: 120,
  growthCosts: 0,
  marketingCosts: 22000,
  logisticsCosts: 1100,
  rdCosts: 19000,
  ceoSalaryCost: 0,
  pensionContributionCost: 0,
  pensionTopUpCost: 0,
  pensionSchemesInDeficit: 0,
  regulatoryBurden: 3500,
  operatingCosts: 200000,
  operatingIncome: -72000,
  federalTax: 0,
  stateTax: 0,
  federalTaxByCountry: {},
  bondInterestCost: 1100,
  bondCouponIncome: 0,
  dividendIncomeReceived: 0,
  governmentBondSubsidy: 0,
  imfFacilityInterestPaidDaily: 0,
  imfFacilityInterestReceivedDaily: 0,
  totalCosts: 201100,
  income: -73100,
  realizedIncome: -79500,
  realizedDividendPaid: 0,
  realizedIncomeTurn: 23,
  dividendDistribution: 0,
  currentGrowthRate: 0,
} as Financials;

describe("corporation income statement", () => {
  it("does not convert anchor-denominated unpaid settlement as Canadian cash", () => {
    render(
      <FinancialsTab
        corporation={{ countryId: "CA", liquidCurrencyCode: "CAD" } as CorporationDetail}
        financials={{ ...financials, supplyAgreementUnpaidAnchor: 700 }}
        balanceSheet={null}
        bondInfo={null}
        corpId="test"
        periodView="turn"
        onPeriodViewChange={vi.fn()}
        sectors={[]}
      />
    );
    const row = screen.getByText("Unpaid settlement, last turn").closest("tr");
    expect(row).toBeTruthy();
    expect(within(row!).getByText("M700")).toBeTruthy();
  });
  it("hides cash arrears on Income statement and shows non-zero arrears unscaled in Cash flow", () => {
    const lastTurnReconciliation = reconcileLastTurn(
      {
        turn: 23,
        revenue: 128000,
        totalCosts: 200000,
        retained: -73100,
        dividendPaid: 0,
        tax: 0,
        cashBefore: 500000,
        cashAfter: 426900,
      },
      []
    );
    const props = {
      corporation: {
        countryId: "US",
        liquidCurrencyCode: "USD",
        currentTurn: 626,
        passThroughTaxStartTurn: 626,
      } as CorporationDetail,
      financials: {
        ...financials,
        lastTurnReconciliation,
        arrears: { turn: 23, paidLastTurn: 123, remaining: 456 },
      },
      balanceSheet: null,
      bondInfo: null,
      corpId: "test",
      periodView: "daily" as const,
      onPeriodViewChange: vi.fn(),
      sectors: [],
    };
    const view = render(<FinancialsTab {...props} />);
    expect(screen.getByText(/Currently applying 4.17%/)).toBeTruthy();
    // Arrears no longer sit at the top of the Income statement.
    expect(screen.queryByText("Arrears remaining")).toBeNull();
    // Switching to Cash flow shows active arrears unscaled.
    fireEvent.click(screen.getByRole("radio", { name: "Cash flow (Turn 23)" }));
    expect(screen.getByText("Arrears paid last turn")).toBeTruthy();
    expect(screen.getByText("Arrears remaining")).toBeTruthy();
    expect(screen.getByText("M123")).toBeTruthy();
    expect(screen.getByText("M456")).toBeTruthy();
    view.rerender(<FinancialsTab {...props} periodView="annual" />);
    expect(screen.getByText("M123")).toBeTruthy();
    expect(screen.getByText("M456")).toBeTruthy();
    // Zero arrears stay hidden even on Cash flow.
    view.rerender(
      <FinancialsTab
        {...props}
        financials={{
          ...props.financials,
          arrears: { turn: 23, paidLastTurn: 0, remaining: 0 },
        }}
      />
    );
    expect(screen.queryByText("Arrears remaining")).toBeNull();
    // Fogged outsiders never see arrears or Cash flow.
    view.rerender(<FinancialsTab {...props} financialFogOfWar={{} as FinancialFogMeta} />);
    expect(screen.queryByText("Arrears remaining")).toBeNull();
  });

  it("falls back to showing active unscaled arrears on Income view when no recorded turn exists", () => {
    const props = {
      corporation: { countryId: "US", liquidCurrencyCode: "USD" } as CorporationDetail,
      financials: {
        ...financials,
        arrears: { turn: 1, paidLastTurn: 123, remaining: 456 },
      },
      balanceSheet: null,
      bondInfo: null,
      corpId: "test",
      periodView: "daily" as const,
      onPeriodViewChange: vi.fn(),
      sectors: [],
    };
    const view = render(<FinancialsTab {...props} />);
    expect(screen.getByText("Arrears paid last turn")).toBeTruthy();
    expect(screen.getByText("Arrears remaining")).toBeTruthy();
    expect(screen.getByText("M123")).toBeTruthy();
    expect(screen.getByText("M456")).toBeTruthy();

    view.rerender(<FinancialsTab {...props} periodView="annual" />);
    expect(screen.getByText("M123")).toBeTruthy();
    expect(screen.getByText("M456")).toBeTruthy();

    view.rerender(
      <FinancialsTab
        {...props}
        financials={{ ...financials, arrears: { turn: 1, paidLastTurn: 0, remaining: 0 } }}
      />
    );
    expect(screen.queryByText("Arrears remaining")).toBeNull();
  });

  it("places Subsidy received after Gross profit so the operating waterfall reconciles", () => {
    const withSubsidy: Financials = {
      ...financials,
      totalRevenue: 368_000,
      maintenanceCosts: 206_000,
      laborCosts: 18_500,
      storeGoodsCost: 4_100,
      freightCosts: 400,
      growthCosts: 0,
      subsidyReceived: 33_800,
      marketingCosts: 1_000,
      logisticsCosts: 500,
      rdCosts: 1_000,
      regulatoryBurden: 0,
      pensionContributionCost: 0,
      pensionTopUpCost: 0,
      ceoSalaryCost: 0,
      operatingIncome: 170_300,
      revenueEffects: [{ key: "trade", label: "Trade deals", amount: 30_500 }],
    };

    render(
      <FinancialsTab
        corporation={{ countryId: "US", liquidCurrencyCode: "USD" } as CorporationDetail}
        financials={withSubsidy}
        balanceSheet={null}
        bondInfo={null}
        corpId="test"
        periodView="daily"
        onPeriodViewChange={vi.fn()}
        sectors={[]}
      />
    );

    // Revenue modifiers render directly without a toggle button.
    expect(screen.queryByText(/toggle modifiers/i)).toBeNull();
    expect(screen.getByText("Trade deals")).toBeTruthy();

    const rows = screen
      .getByRole("heading", { name: "Income statement" })
      .closest("section")!
      .querySelectorAll("tbody tr");
    const texts = Array.from(rows, (r) => r.textContent ?? "");
    const grossRevenueIdx = texts.findIndex((t) => t.includes("Gross revenue"));
    const grossProfitIdx = texts.findIndex((t) => t.includes("Gross profit"));
    const subsidyIdx = texts.findIndex((t) => t.includes("Subsidy received"));
    const operatingIncomeIdx = texts.findIndex((t) => t.includes("Operating income"));

    expect(grossRevenueIdx).toBeGreaterThan(-1);
    expect(grossProfitIdx).toBeGreaterThan(grossRevenueIdx);
    expect(subsidyIdx).toBeGreaterThan(grossProfitIdx);
    expect(operatingIncomeIdx).toBeGreaterThan(subsidyIdx);
    expect(texts[subsidyIdx]).toContain("+M33800");
    expect(texts[subsidyIdx]).toContain("9.2%");
    expect(texts[subsidyIdx]).not.toContain("not in gross revenue");
    expect(texts[grossProfitIdx]).toContain("+M139000");
    expect(texts[operatingIncomeIdx]).toContain("+M170300");
  });

  it("separates Recorded income and Cash flow bridge instead of stacking duplicate cards", () => {
    const lastTurnReconciliation = reconcileLastTurn(
      {
        turn: 505,
        revenue: 369_552,
        totalCosts: 221_272,
        retained: 126_877,
        dividendPaid: 31_178,
        tax: 1_957,
        cashBefore: 617_780,
        cashAfter: 738_494,
      },
      [{ type: "corp_fine", amount: -1_369 }]
    );

    render(
      <FinancialsTab
        corporation={{ countryId: "US", liquidCurrencyCode: "USD" } as CorporationDetail}
        financials={{ ...financials, lastTurnReconciliation }}
        balanceSheet={null}
        bondInfo={null}
        corpId="test"
        periodView="turn"
        onPeriodViewChange={vi.fn()}
        sectors={[]}
      />
    );

    // On Forecast, the recorded card is not stacked above Income statement.
    expect(screen.queryByText("Cash at the previous recorded close")).toBeNull();
    expect(screen.getByText("Forecast, next turn")).toBeTruthy();

    // Switching to Recorded shows Turn 505 P&L inside the same card without Cash bridge.
    fireEvent.click(screen.getByRole("radio", { name: "Recorded (Turn 505)" }));
    expect(screen.getByText("Income, as recorded")).toBeTruthy();
    expect(screen.queryByText("Cash at the previous recorded close")).toBeNull();

    // Switching to Cash flow shows grouped Operating/Investing/Financing + Cash position sidebar without GroupOverviewCard.
    expect(screen.getByTestId("group-overview-card")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Cash flow (Turn 505)" }));
    expect(screen.getByText("Cash at the previous recorded close")).toBeTruthy();
    expect(screen.getByText("Operating activities")).toBeTruthy();
    expect(screen.getByText("Fines")).toBeTruthy();
    expect(screen.getByText("Cash position")).toBeTruthy();
    expect(screen.queryByText("Income, as recorded")).toBeNull();
    expect(screen.queryByTestId("group-overview-card")).toBeNull();
  });
  it("labels a fogged statement as an estimate in the header, not only in a tooltip", () => {
    const props = {
      corporation: { countryId: "US", liquidCurrencyCode: "USD" } as CorporationDetail,
      financials,
      balanceSheet: null,
      bondInfo: null,
      corpId: "test",
      periodView: "daily" as const,
      onPeriodViewChange: vi.fn(),
      sectors: [],
    };
    const live = render(<FinancialsTab {...props} />);
    expect(screen.queryByTestId("fog-estimate-label")).toBeNull();
    expect(screen.getByRole("heading", { name: "Income statement" })).toBeTruthy();
    live.unmount();
    render(
      <FinancialsTab
        {...props}
        financialFogOfWar={{ isFinancialFogOfWar: true, maxDeviation: 0.1 } as FinancialFogMeta}
      />
    );
    expect(screen.getByTestId("fog-estimate-label").textContent).toContain(
      "Estimate from the last quarterly report, within about 10%"
    );
    expect(screen.getByRole("heading", { name: "Income statement (estimate)" })).toBeTruthy();
  });
  it("places non-zero construction memos outside direct costs and hides zero rows", () => {
    const props = {
      corporation: { countryId: "US", liquidCurrencyCode: "USD" } as CorporationDetail,
      financials,
      balanceSheet: null,
      bondInfo: null,
      corpId: "test",
      periodView: "daily" as const,
      onPeriodViewChange: vi.fn(),
    };
    const none = render(<FinancialsTab {...props} sectors={[]} />);
    expect(screen.queryByText("Construction ordered on the latest turn")).toBeNull();
    expect(screen.queryByText("Construction in progress (paid, still to arrive)")).toBeNull();
    none.unmount();
    render(
      <FinancialsTab
        {...props}
        sectors={[
          {
            constructionInProgressAnchor: 11_000,
            constructionOrderedAnchor: 4_000,
          } as unknown as SectorDetail,
        ]}
      />
    );
    expect(screen.getByText("Capital expenditure (memo)")).toBeTruthy();
    expect(screen.getByText("M11000")).toBeTruthy();
    expect(screen.getByText("M4000")).toBeTruthy();
  });
  it("shows the estimate-to-recorded change before a retained loss", () => {
    render(
      <FinancialsTab
        corporation={{ countryId: "US", liquidCurrencyCode: "USD" } as CorporationDetail}
        financials={financials}
        balanceSheet={null}
        bondInfo={null}
        corpId="test"
        periodView="daily"
        onPeriodViewChange={vi.fn()}
        sectors={[]}
      />
    );
    expect(screen.getAllByText("Freight charges")).toHaveLength(2);
    expect(screen.getByText("Freight revenue")).toBeTruthy();
    expect(screen.getByText("Net income, forecast")).toBeTruthy();
    expect(screen.getByText("Difference from forecast")).toBeTruthy();
    expect(screen.getByText("-M6400")).toBeTruthy();
    expect(screen.getByText(/Forecast figures use today's sectors and budgets/)).toBeTruthy();
  });
  it("shows the federal tax charged on bond coupon income under Federal tax", () => {
    const props = {
      corporation: { countryId: "US", liquidCurrencyCode: "USD" } as CorporationDetail,
      financials: {
        ...financials,
        operatingIncome: 6886,
        federalTax: 2194,
        federalTaxByCountry: { US: 1516, JP: 678 },
        bondCouponIncome: 4265,
        bondCouponFederalTax: 640,
      },
      balanceSheet: null,
      bondInfo: null,
      corpId: "test",
      periodView: "daily" as const,
      onPeriodViewChange: vi.fn(),
      sectors: [],
    };
    const view = render(<FinancialsTab {...props} />);
    const line = screen.getByText("Of which: federal tax on bond coupon income");
    expect(line).toBeTruthy();
    expect(screen.getByText("Bond coupon income")).toBeTruthy();
    expect(
      view.container.querySelector('[title*="Includes tax on bond coupon income"]')
    ).toBeTruthy();
    view.rerender(
      <FinancialsTab {...props} financials={{ ...props.financials, bondCouponFederalTax: 0 }} />
    );
    expect(screen.queryByText("Of which: federal tax on bond coupon income")).toBeNull();
  });

  it("explains unpaid bond coupons when last turn settled below owed", () => {
    render(
      <FinancialsTab
        corporation={{ countryId: "US", liquidCurrencyCode: "USD" } as CorporationDetail}
        financials={{
          ...financials,
          bondCouponIncome: 3500,
          income: 9300,
          realizedIncome: 5800,
          realizedDividendPaid: 0,
          realizedIncomeTurn: 577,
          realizedBondCouponIncome: 0,
          realizedBondCouponExpected: 3450,
        }}
        balanceSheet={null}
        bondInfo={null}
        corpId="test"
        periodView="daily"
        onPeriodViewChange={vi.fn()}
        sectors={[]}
      />
    );
    expect(screen.getByText(/Turn 577 settled M0 of M3450 owed \(issuer arrears\)/)).toBeTruthy();
    expect(screen.getByText(/M3450 unpaid bond coupons last turn/)).toBeTruthy();
  });
});

describe("income statement by country", () => {
  const country = (
    countryId: string,
    sectorCount: number,
    revenue: number,
    result: number,
    over: Record<string, number> = {}
  ) => ({
    countryId,
    sectorCount,
    revenue,
    freightIncome: 0,
    maintenanceCosts: 250,
    laborCosts: 150,
    freightCosts: 60,
    growthCosts: 0,
    regulatoryBurden: 20,
    federalTax: 40,
    stateTax: 15,
    result,
    ...over,
  });
  const byCountry = [
    country("US", 14, 640, 222),
    country("UK", 4, 182, 57),
    country("JP", 2, 72, -3),
  ];
  // The Cost mix sidebar stays corporation-wide, so read the statement itself.
  const statement = () =>
    screen.getByRole("heading", { name: "Income statement" }).closest("section")!;
  const show = (rows = byCountry) =>
    render(
      <FinancialsTab
        corporation={
          {
            _id: "c1",
            countryId: "US",
            liquidCurrencyCode: "USD",
            brandColor: "#3b82f6",
          } as CorporationDetail
        }
        financials={{ ...financials, byCountry: rows } as Financials}
        balanceSheet={null}
        bondInfo={null}
        corpId="test"
        periodView="daily"
        onPeriodViewChange={vi.fn()}
        sectors={[]}
      />
    );

  it("offers no country filter to a corporation in one country", () => {
    show([country("US", 3, 640, 222)]);
    expect(screen.queryByRole("combobox", { name: "Country" })).toBeNull();
    expect(screen.queryByRole("img", { name: /^Revenue by country/ })).toBeNull();
  });

  it("on All, draws revenue by country with each country's share and result", () => {
    show();
    expect(screen.getByRole("combobox", { name: "Country" })).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Revenue by country/ })).toBeTruthy();
    const table = screen.getByRole("table", { name: "Revenue by country" });
    const uk = within(table).getByRole("button", { name: "United Kingdom" }).closest("tr")!;
    expect(within(uk).getByText("4")).toBeTruthy();
    expect(within(uk).getByText("20.4%")).toBeTruthy();
    const jp = within(table).getByRole("button", { name: "Japan" }).closest("tr")!;
    expect(within(jp).getByText("-M3").className).toContain("text-error");
    // The whole-corporation statement is still there on All.
    expect(within(statement()).getByText("Marketing")).toBeTruthy();
  });

  it("narrows the statement to one country's own revenue and costs", () => {
    show();
    fireEvent.change(screen.getByRole("combobox", { name: "Country" }), {
      target: { value: "UK" },
    });
    expect(screen.queryByRole("img", { name: /^Revenue by country/ })).toBeNull();
    const s = statement();
    expect(within(s).getByText("Gross revenue, 4 sectors")).toBeTruthy();
    expect(within(s).getByText("M182")).toBeTruthy();
    expect(within(s).getByText("Wages")).toBeTruthy();
    expect(within(s).getByText("Result in United Kingdom")).toBeTruthy();
    expect(within(s).getByText("+M57")).toBeTruthy();
    // Corporation-wide costs belong to no country.
    expect(within(s).queryByText("Marketing")).toBeNull();
    expect(within(s).getByText(/Corporation-wide costs/)).toBeTruthy();
  });

  it("selects a country from its row in the table", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Japan" }));
    expect((screen.getByRole("combobox", { name: "Country" }) as HTMLSelectElement).value).toBe(
      "JP"
    );
    expect(screen.getByText("Result in Japan")).toBeTruthy();
  });
});

it.each([
  ["turn", 2400],
  ["daily", 57600],
  ["annual", 115200],
] as const)("puts quarterly rates on the selected %s basis", (periodView, expectedRevenue) => {
  render(
    <FinancialsTab
      corporation={{ countryId: "US", liquidCurrencyCode: "USD" } as CorporationDetail}
      financials={financials}
      balanceSheet={null}
      bondInfo={null}
      corpId="test"
      periodView={periodView}
      onPeriodViewChange={vi.fn()}
      sectors={[]}
      financialFogOfWar={{
        isFinancialFogOfWar: true,
        maxDeviation: 0.1,
        fogSourceTurn: 12,
        lastQuarterly: {
          revenue: 2400,
          totalCosts: 1000,
          income: 400,
          liquidCapital: 5000,
          turn: 12,
          currencyCode: "USD",
          marketingStrength: 0,
          logisticsStrength: 0,
        },
      }}
    />
  );
  const table = screen.getByText("Last report").closest("table")!;
  expect(within(table).getByText(`M${expectedRevenue}`)).toBeTruthy();
  expect(within(table).getByText(`(M${expectedRevenue / 2.4})`)).toBeTruthy();
});

it("shows group supply rebates paid and received as indented reconciliation lines when non-zero", () => {
  const { rerender } = render(
    <FinancialsTab
      corporation={{ countryId: "US", liquidCurrencyCode: "USD" } as CorporationDetail}
      financials={{
        ...financials,
        groupSupplyRebatePaid: 2400,
        groupSupplyRebateReceived: 4800,
      }}
      balanceSheet={null}
      bondInfo={null}
      corpId="test"
      periodView="daily"
      onPeriodViewChange={vi.fn()}
      sectors={[]}
    />
  );
  expect(screen.getByText("Group supply rebates paid")).toBeTruthy();
  expect(screen.getByText("Group supply rebates received")).toBeTruthy();
  expect(screen.getByText("Already netted from gross revenue")).toBeTruthy();
  expect(screen.getByText("Already netted from sector maintenance")).toBeTruthy();

  rerender(
    <FinancialsTab
      corporation={{ countryId: "US", liquidCurrencyCode: "USD" } as CorporationDetail}
      financials={financials}
      balanceSheet={null}
      bondInfo={null}
      corpId="test"
      periodView="daily"
      onPeriodViewChange={vi.fn()}
      sectors={[]}
    />
  );
  expect(screen.queryByText("Group supply rebates paid")).toBeNull();
  expect(screen.queryByText("Group supply rebates received")).toBeNull();
});
