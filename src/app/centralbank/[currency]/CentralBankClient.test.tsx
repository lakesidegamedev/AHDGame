/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MONEY_ACCOUNTING_VERSION } from "@/lib/moneySupply/rules/calculate";
import { getBankIdentity } from "@/lib/constants/institutionIdentity";
import messages from "../../../../messages/en/centralBank.json";
import type { BankData } from "./components/centralBankTypes";
import { CENTRAL_BANK_LAYOUT_STORAGE_KEY } from "./components/centralBankLayout";
import CentralBankClient, { type CentralBankChrome } from "./CentralBankClient";

vi.mock("next-intl", () => ({
  useTranslations:
    () =>
    (key: string, values: Record<string, string | number> = {}) => {
      const message = key
        .split(".")
        .reduce<unknown>(
          (value, part) => (value as Record<string, unknown>)[part],
          messages.centralBank
        );
      return String(message).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
    },
}));

const routerReplaceMock = vi.fn();
let currentTabQuery: string | null = null;

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplaceMock }),
  usePathname: () => "/centralbank/usd",
  useSearchParams: () => new URLSearchParams(currentTabQuery ? `tab=${currentTabQuery}` : ""),
}));

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    currencyCode: "USD",
    displayCurrencyPreference: "local",
    formatAmount: (value: number) => `$${value}`,
    forexRates: null,
    toInternalFrom: (value: number) => value,
  }),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock("@/hooks/useGameEvents", () => ({
  useGameEvents: vi.fn(),
  useGameTurnStatus: () => ({ currentTurn: 555, nextTurnAt: null }),
}));

vi.mock("@/components/BackButton", () => ({
  default: () => <div data-testid="back-button" />,
}));

vi.mock("@/components/charts/EconomicTrendsChart", () => ({
  EconomicTrendsChart: () => <div data-testid="economic-trends-chart" />,
}));

vi.mock("./components/FomcCommitteeTab", () => ({
  FomcCommitteeTab: () => <div data-testid="fomc-committee-tab">FOMC Desk</div>,
}));

vi.mock("./components/CentralBankMoneySupplyTab", () => ({
  CentralBankMoneySupplyTab: ({ showAllSubViews }: { showAllSubViews?: boolean }) => (
    <div data-testid="money-supply-tab" data-all-subviews={showAllSubViews ? "true" : "false"}>
      Money Supply Desk
    </div>
  ),
}));

vi.mock("./components/CentralBankFxBalanceTab", () => ({
  CentralBankFxBalanceTab: ({ showAllSubViews }: { showAllSubViews?: boolean }) => (
    <div data-testid="fx-balance-tab" data-all-subviews={showAllSubViews ? "true" : "false"}>
      FX &amp; Balance Sheet Desk
    </div>
  ),
}));

vi.mock("./components/CentralBankSupervisionTab", () => ({
  CentralBankSupervisionTab: ({ showAllSubViews }: { showAllSubViews?: boolean }) => (
    <div data-testid="supervision-tab" data-all-subviews={showAllSubViews ? "true" : "false"}>
      Supervision Desk
    </div>
  ),
}));

vi.mock("./components/CentralBankAccountsTab", () => ({
  CentralBankAccountsTab: () => <div data-testid="accounts-tab">My Accounts Desk</div>,
}));

vi.mock("./components/CentralBankAdminTab", () => ({
  CentralBankAdminTab: () => <div data-testid="admin-tab">Admin Desk</div>,
}));

vi.mock("./components/PolicyTargetGuidancePanel", () => ({
  PolicyTargetGuidancePanel: () => <div data-testid="policy-guidance-panel">Policy Guidance</div>,
}));

vi.mock("./components/RateCorridor", () => ({
  RateCorridor: () => <div data-testid="rate-corridor">Rate Corridor</div>,
}));

const CHROME: CentralBankChrome = {
  countryName: "United States",
  executiveLabel: "President",
  identity: getBankIdentity("US"),
};

function makeBankData(): BankData {
  return {
    countryId: "US",
    bankName: "The Federal Reserve",
    chairTitle: "Federal Reserve Chair",
    nationalCurrency: "USD",
    governmentControlled: false,
    committeeSeated: true,
    isChair: true,
    isPolicyChair: true,
    isAdmin: true,
    isExecutive: false,
    chair: {
      _id: "char-1",
      name: "Jerome Example",
      party: "Independent",
    },
    chairMode: "player",
    chairAppointedAt: 100,
    chairTermExpiresAtTurn: 700,
    chairInfamy: 0,
    resolveStreak: 4,
    primeRate: 4.5,
    currentInflation: 2.1,
    expectedInflation: 2.0,
    targetInflation: 2.0,
    neutralPrimeRate: 3.0,
    effectiveRate: 4.5,
    currentTurn: 555,
    interestRateHistory: [{ turn: 554, rate: 4.5 }],
    inflationHistory: [{ turn: 554, rate: 2.1 }],
    gdpGrowthHistory: [{ turn: 554, rate: 2.5 }],
    savingsFlowHistory: [],
    rateScale: { AAA: 5.0, AA: 5.5, A: 6.0, BBB: 6.5, BB: 7.5, B: 8.5, CCC: 10.0 },
    nominations: [],
    nominationWindowOpen: false,
    lobbyingTotals: {},
    moneySupply: {
      accountingVersion: MONEY_ACCOUNTING_VERSION,
      turn: 555,
      currencyCode: "USD",
      m1: 1_000,
      m2: 2_000,
      annualizedM2GrowthPct: 3.0,
      householdLiquid: 200,
      campaignLiquid: 50,
      nppLiquid: 50,
      corporateLiquid: 300,
      partyLiquid: 50,
      governmentLiquid: 200,
      fundLiquid: 100,
      organizationLiquid: 50,
      householdSavings: 500,
      externalBroadMoney: 500,
      bankReserves: 100,
      creditOutstanding: 400,
      sovereignBondsOutstanding: 5_000,
      centralBankBondHoldings: 200,
      netMoneyCreatedLifetime: 50,
      lastOperationTurn: null,
      lastPolicyEvaluation: null,
      operations: [],
      eligibleBonds: [],
    },
    balanceSheet: {
      homeCurrency: "USD",
      bankReserves: 10_000_000,
      totalLoansOutstanding: 1_000_000,
      systemCap: 20_000_000,
      reservePortfolio: {
        totalReservesHomeValue: 15_000_000,
        foreignEntries: [],
      },
    },
    inflationBreakdown: [],
    inflationBreakdownTotal: 2.1,
  } as unknown as BankData;
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  routerReplaceMock.mockReset();
  currentTabQuery = null;
  vi.unstubAllGlobals();
});

describe("CentralBankClient layout toggle", () => {
  it("defaults to Separated mode and switches cleanly to Combined mode with all tools on one screen", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => makeBankData(),
      })
    );

    render(<CentralBankClient countryId="US" members={[]} chrome={CHROME} />);

    await screen.findByRole("button", { name: "Overview" });
    expect(screen.getByRole("button", { name: "FOMC" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Money & liquidity" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "FX & balance sheet" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Supervision" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Separated" }).getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(screen.getByRole("button", { name: "Combined" }).getAttribute("aria-pressed")).toBe(
      "false"
    );
    expect(screen.queryByTestId("central-bank-combined")).toBeNull();

    // Toggle to Combined view
    fireEvent.click(screen.getByRole("button", { name: "Combined" }));

    const combined = await screen.findByTestId("central-bank-combined");
    expect(combined).toBeTruthy();
    expect(window.localStorage.getItem(CENTRAL_BANK_LAYOUT_STORAGE_KEY)).toBe("combined");
    expect(screen.getByRole("button", { name: "Combined" }).getAttribute("aria-pressed")).toBe(
      "true"
    );

    // Tab bar collapses individual policy tabs into All tools while keeping My accounts and Admin
    expect(screen.getByRole("button", { name: "All tools" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "My accounts" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Admin" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Overview" })).toBeNull();

    // Every policy desk renders simultaneously with showAllSubViews enabled
    expect(screen.getByTestId("fomc-committee-tab")).toBeTruthy();
    expect(screen.getByTestId("policy-guidance-panel")).toBeTruthy();
    expect(screen.getByTestId("money-supply-tab").getAttribute("data-all-subviews")).toBe("true");
    expect(screen.getByTestId("fx-balance-tab").getAttribute("data-all-subviews")).toBe("true");
    expect(screen.getByTestId("supervision-tab").getAttribute("data-all-subviews")).toBe("true");
    expect(screen.getByTestId("economic-trends-chart")).toBeTruthy();
    expect(screen.getByTestId("rate-corridor")).toBeTruthy();

    // Toggle back to Separated view
    fireEvent.click(screen.getByRole("button", { name: "Separated" }));
    expect(window.localStorage.getItem(CENTRAL_BANK_LAYOUT_STORAGE_KEY)).toBe("separated");
    expect(screen.getByRole("button", { name: "Overview" })).toBeTruthy();
    expect(screen.queryByTestId("central-bank-combined")).toBeNull();
  });

  it("opens directly in Combined mode when stored in localStorage and keeps My accounts reachable", async () => {
    window.localStorage.setItem(CENTRAL_BANK_LAYOUT_STORAGE_KEY, "combined");
    currentTabQuery = "accounts";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => makeBankData(),
      })
    );

    render(<CentralBankClient countryId="US" members={[]} chrome={CHROME} />);

    // Viewing ?tab=accounts still renders My accounts while staying in Combined mode
    await screen.findByTestId("accounts-tab");
    expect(screen.getByRole("button", { name: "All tools" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Combined" }).getAttribute("aria-pressed")).toBe(
      "true"
    );

    // Clicking Combined while on My accounts navigates back to All tools
    fireEvent.click(screen.getByRole("button", { name: "Combined" }));
    expect(routerReplaceMock).toHaveBeenCalledWith("/centralbank/usd", { scroll: false });
  });
});

it("reports runaway inflation in the header when the bank flags it", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ...makeBankData(),
        inflationRegimeV2Enabled: true,
        inflationRegime: "runaway",
        currentInflation: 27,
      }),
    })
  );
  render(<CentralBankClient countryId="US" members={[]} chrome={CHROME} />);
  await screen.findByRole("button", { name: "Overview" });
  expect(screen.getByText("Target 2.00% · V2 Runaway")).toBeTruthy();
});
