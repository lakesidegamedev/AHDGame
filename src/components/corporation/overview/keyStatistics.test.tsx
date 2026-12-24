/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { recordedRevenueSplit, revenueSplit } from "./keyStatisticsModel";
import { KeyStatistics, type KeyStatisticsProps } from "./KeyStatistics";

const money = {
  code: "USD" as const,
  toAnchor: (n: number) => n,
  fmt: (n: number) => `$${Math.round(n)}`,
  fmtFull: (n: number) => `$${Math.round(n)}.00`,
  fmtSigned: (n: number) => `${n > 0 ? "+" : n < 0 ? "-" : ""}$${Math.round(Math.abs(n))}`,
  fmtPrice: (n: number) => `$${n.toFixed(2)}`,
};

const financials = {
  totalRevenue: 48.2,
  totalCosts: 42.1,
  operatingIncome: 6.1,
  effectiveDividendRate: 35,
  currentGrowthRate: 3.2,
  growthRateIsRealized: true,
};
const basis = { netIncome: 4.4, dividendPaid: 1.5, retained: 2.9, isRealized: true };

function props(overrides: Partial<KeyStatisticsProps> = {}): KeyStatisticsProps {
  return {
    corporation: {
      sharePrice: 42.18,
      marketCapitalization: 1270,
      totalShares: 30_100_000,
      publicFloat: 18_782_400,
      isPrivate: false,
      liquidCapital: 84.6,
      dividendRate: 35,
      equityMarketPoolActive: true,
      marketBidPrice: 42.05,
      marketAskPrice: 42.31,
    } as KeyStatisticsProps["corporation"],
    financials: financials as KeyStatisticsProps["financials"],
    basis,
    netMargin: 9.1,
    currentGrowthRate: 3.2,
    balanceSheet: {
      equity: { bookValue: 910, totalEquity: 910, marketCapitalization: 1270 },
      assets: { totalAssets: 1220 },
    } as KeyStatisticsProps["balanceSheet"],
    bondInfo: {
      totalDebt: 310,
      bonds: [],
      creditRating: { rating: "A", effectiveCouponRate: 4.75 },
    } as unknown as KeyStatisticsProps["bondInfo"],
    leverageRating: "A",
    creditComposite: 74,
    activeBonds: 3,
    money,
    periodView: "turn",
    fogged: false,
    canSeeMarket: true,
    isCeo: false,
    onTabChange: vi.fn(),
    cashAccent: undefined,
    ...overrides,
  };
}

describe("revenueSplit", () => {
  it("interest and tax is operating minus net income", () => {
    const split = revenueSplit(financials, basis)!;
    expect(split.interestAndTax).toBeCloseTo(1.7, 5);
    expect(split.costs).toBe(42.1);
    expect(split.dividends).toBe(1.5);
    expect(split.retained).toBe(2.9);
  });

  it("adds up to revenue when net income is above operating income", () => {
    const f = { totalRevenue: 100, totalCosts: 76, operatingIncome: 24 };
    const split = revenueSplit(f, { netIncome: 29, dividendPaid: 0, retained: 29 })!;
    expect(split.costs + split.interestAndTax + split.dividends + split.retained).toBeCloseTo(100);
    expect(split.interestAndTax).toBe(0);
  });

  it("counts interest once when total costs include it", () => {
    const f = { totalRevenue: 100, totalCosts: 80, operatingIncome: 25 };
    const split = revenueSplit(f, { netIncome: 20, dividendPaid: 5, retained: 15 })!;
    expect(split.costs + split.interestAndTax + split.dividends + split.retained).toBeCloseTo(100);
  });

  it("is null at zero revenue", () => {
    expect(revenueSplit({ ...financials, totalRevenue: 0 }, basis)).toBeNull();
  });

  it("is null for a loss-making period, where the parts no longer add up to revenue", () => {
    expect(revenueSplit(financials, { ...basis, netIncome: -2, retained: -3.5 })).toBeNull();
  });
});

describe("KeyStatistics leverage row", () => {
  it("says loading while the bond request is pending", () => {
    render(<KeyStatistics {...props({ bondInfo: null, leverageRating: null })} />);
    expect(screen.getByText("Loading")).toBeTruthy();
    expect(screen.queryByText("Retry")).toBeNull();
  });

  it("stops saying loading when the request failed and offers a retry", () => {
    const retry = vi.fn();
    render(
      <KeyStatistics
        {...props({
          bondInfo: null,
          leverageRating: null,
          bondInfoFailed: true,
          onRetryBondInfo: retry,
        })}
      />
    );
    expect(screen.queryByText("Loading")).toBeNull();
    expect(screen.getByText("Could not load")).toBeTruthy();
    screen.getByText("Retry").click();
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe("KeyStatistics", () => {
  it("draws the three ledger columns with their charts", () => {
    render(<KeyStatistics {...props()} />);
    expect(screen.getByRole("heading", { name: "Market" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Earnings" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Balance sheet" })).toBeTruthy();
    expect(screen.getByRole("img", { name: /Market cap .* against book value/ })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Where revenue goes" })).toBeTruthy();
    expect(screen.getByRole("img", { name: /Rating scale/ })).toBeTruthy();
    expect(screen.getByRole("img", { name: /Cash .* against total debt/ })).toBeTruthy();
  });

  it("no earnings chart at zero revenue", () => {
    render(
      <KeyStatistics
        {...props({
          financials: { ...financials, totalRevenue: 0 } as KeyStatisticsProps["financials"],
        })}
      />
    );
    expect(screen.queryByRole("img", { name: "Where revenue goes" })).toBeNull();
  });

  it("fogged values carry a tilde", () => {
    render(<KeyStatistics {...props({ fogged: true })} />);
    expect(screen.getAllByText(/^~\$/).length).toBeGreaterThan(0);
  });

  it("market vs book hidden when book value is null", () => {
    render(<KeyStatistics {...props({ balanceSheet: null })} />);
    expect(screen.queryByRole("img", { name: /against book value/ })).toBeNull();
  });

  it("hides market figures from a viewer who cannot see the market", () => {
    render(<KeyStatistics {...props({ canSeeMarket: false })} />);
    expect(screen.queryByText("Share price")).toBeNull();
    expect(screen.queryByRole("img", { name: /against book value/ })).toBeNull();
  });

  it("shows the pool quote for a listed corporation only", () => {
    const listed = render(<KeyStatistics {...props()} />);
    expect(screen.getByText("Bid / ask")).toBeTruthy();
    listed.unmount();
    const base = props();
    // A private corporation's shares do not trade on the market.
    render(
      <KeyStatistics
        {...props({ corporation: { ...base.corporation, isPrivate: true, publicFloat: 0 } })}
      />
    );
    expect(screen.queryByText("Bid / ask")).toBeNull();
  });
});

describe("recordedRevenueSplit", () => {
  const statement = {
    revenue: 220_112,
    costs: 208_389,
    tax: 3_048,
    otherNet: 0,
    dividendPaid: 434,
    retained: 8_241,
  };

  it("reads every part from the recorded turn and adds back to revenue", () => {
    const split = recordedRevenueSplit(statement)!;
    expect(split.costs + split.interestAndTax + split.dividends + split.retained).toBe(
      statement.revenue
    );
    expect(split.interestAndTax).toBe(3_048);
  });

  it("matches the Finance statement tax, not a forecast-minus-recorded gap", () => {
    expect(recordedRevenueSplit({ ...statement, otherNet: -1_000 })!.interestAndTax).toBe(4_048);
  });

  it("is null for a loss, as the forecast split is", () => {
    expect(recordedRevenueSplit({ ...statement, retained: -5 })).toBeNull();
  });

  it("keeps the recorded turn split when non-operating inflows exceed tax", () => {
    const split = recordedRevenueSplit({
      revenue: 10_281,
      costs: 5_082,
      tax: 166,
      otherNet: 769,
      dividendPaid: 0,
      retained: 5_802,
    })!;
    expect(split).not.toBeNull();
    expect(split.interestAndTax).toBe(0);
    expect(split.costs + split.interestAndTax + split.dividends + split.retained).toBe(10_281);
  });

  it("is null when retained earnings exceed recorded revenue", () => {
    expect(
      recordedRevenueSplit({
        revenue: 1_000,
        costs: 400,
        tax: 50,
        otherNet: 900,
        dividendPaid: 0,
        retained: 1_450,
      })
    ).toBeNull();
  });
});

describe("KeyStatistics forecast reconciliation", () => {
  it("shows forecast net income beside recorded net income when unpaid bond coupons create a gap", () => {
    const perTurn = (n: number) => n * 24;
    render(
      <KeyStatistics
        {...props({
          financials: {
            ...financials,
            totalRevenue: perTurn(10_300),
            operatingIncome: perTurn(6_500),
            income: perTurn(9_300),
            bondCouponIncome: perTurn(3_500),
            realizedIncome: perTurn(5_800),
            realizedDividendPaid: 0,
            realizedIncomeTurn: 577,
            realizedBondCouponIncome: 0,
            realizedBondCouponExpected: perTurn(3_450),
          } as KeyStatisticsProps["financials"],
          basis: {
            netIncome: perTurn(5_800),
            dividendPaid: 0,
            retained: perTurn(5_800),
            isRealized: true,
          },
        })}
      />
    );
    expect(screen.getByText("recorded, turn 577")).toBeTruthy();
    expect(screen.getByText("Net income, forecast/turn")).toBeTruthy();
    expect(screen.getByText("+$9300")).toBeTruthy();
    expect(screen.getByText("includes $3450 unpaid coupons")).toBeTruthy();
  });
});

describe("KeyStatistics for a private corporation", () => {
  it("shows book value per share instead of a share price", () => {
    render(
      <KeyStatistics
        {...props({
          corporation: {
            sharePrice: 0.21,
            marketCapitalization: 210,
            totalShares: 1000,
            publicFloat: 0,
            isPrivate: true,
            liquidCapital: 50,
            dividendRate: 0,
          } as KeyStatisticsProps["corporation"],
          balanceSheet: {
            equity: { bookValue: 150, totalEquity: 150, marketCapitalization: 210 },
            assets: { totalAssets: 200 },
          } as KeyStatisticsProps["balanceSheet"],
        })}
      />
    );
    expect(screen.getByText("Book value / share")).toBeTruthy();
    expect(screen.getByText("$0.15")).toBeTruthy();
    expect(screen.queryByText("Share price")).toBeNull();
    expect(screen.queryByText("$0.21")).toBeNull();
  });
});

describe("KeyStatistics effective coupon row", () => {
  it("shows the effective coupon when the corporation carries debt", () => {
    render(<KeyStatistics {...props()} />);
    expect(screen.getByText("Effective coupon")).toBeTruthy();
  });

  it("hides the effective coupon when total debt is zero", () => {
    render(
      <KeyStatistics
        {...props({
          bondInfo: {
            totalDebt: 0,
            bonds: [],
            creditRating: { rating: "AAA", effectiveCouponRate: 2.5 },
          } as unknown as KeyStatisticsProps["bondInfo"],
          leverageRating: "AAA",
          creditComposite: 100,
          activeBonds: 0,
        })}
      />
    );
    expect(screen.queryByText("Effective coupon")).toBeNull();
  });
});
