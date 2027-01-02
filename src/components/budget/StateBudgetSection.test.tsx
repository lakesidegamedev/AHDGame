// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import profileMessages from "../../../messages/en/profile.json";
import { StateBudgetSection } from "./StateBudgetSection";
import { reconcileRevenueLines } from "@/lib/budget/rules/stateRevenueLines";
import {
  buildStateBudgetBalanceReasons,
  formatStateRevenueLabel,
  reconcileStateSpendingLines,
} from "./stateBudgetReconciliation";

vi.mock("./BudgetSummaryCard", () => ({
  BudgetSummaryCard: ({ label, value }: { label: string; value: number }) => (
    <div>
      {label}: {value}
    </div>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows zero annual surplus and accumulated cash as separate measures", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      json: async () => ({
        budget: {
          fiscalYear: 2027,
          balance: 125,
          surplus: 0,
          revenue: { total: 100 },
          spending: { total: 100, byCategory: { education: 100 } },
        },
        grantBreakdown: [{ program: "Medicaid", amount: 10 }],
        grantBreakdownNote: "Estimated program split.",
      }),
    })
  );
  render(<StateBudgetSection stateId="TX" countryId="US" regionCode="TX" />);
  expect(await screen.findByText("Annual surplus / deficit: 0")).toBeTruthy();
  expect(screen.getByText("Cash balance: 125")).toBeTruthy();
  expect(screen.getByText("Estimated program split.")).toBeTruthy();
});

it("lists debt and annual interest payments separately from programme costs", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      json: async () => ({
        budget: {
          fiscalYear: 2027,
          balance: 0,
          surplus: -5_000_000,
          financing: { principal: 100_000_000 },
          revenue: { total: 100_000_000 },
          spending: {
            total: 105_000_000,
            interestPayments: 5_000_000,
            byCategory: { education: 100_000_000 },
          },
        },
        grantBreakdown: [],
      }),
    })
  );
  render(<StateBudgetSection stateId="TX" countryId="US" regionCode="TX" />);
  expect(await screen.findByText("Debt: 100000000")).toBeTruthy();
  const spendingCard = screen.getByText("Spending by category").parentElement!;
  expect(spendingCard.textContent).toContain("Interest payments");
  expect(spendingCard.textContent).toContain("$5.0M");
});

it("reconciles all state revenue and spending lines to their totals with no em or en dashes", async () => {
  const revenue = {
    incomeTax: 40_000_000,
    capitalGainsTax: 6_000_000,
    salesTax: 30_000_000,
    domesticCorporateTax: 15_000_000,
    foreignCorporateTax: 5_000_000,
    propertyTax: 12_000_000,
    exciseTax: 4_000_000,
    severanceTax: 3_000_000,
    estateTax: 2_000_000,
    tradeTax: 1_000_000,
    federalGrants: 20_000_000,
    resourceRoyalties: 2_500_000,
    other: 1_500_000,
    total: 142_000_000,
  };
  const spending = {
    byCategory: {
      education: 35_000_000,
      healthcare: 28_000_000,
      transportation: 14_000_000,
      publicSafety: 12_000_000,
      welfareAndHousing: 11_000_000,
      pensionsAndBenefits: 9_000_000,
      environmentAndEnergy: 6_000_000,
      sectorSubsidies: 5_000_000,
      other: 4_000_000,
    },
    resourceProspecting: 3_000_000,
    interestPayments: 8_000_000,
    total: 135_000_000,
  };

  const revReconciled = reconcileRevenueLines(revenue);
  expect(revReconciled.lines.reduce((s, l) => s + l.value, 0)).toBe(revenue.total);
  expect(revReconciled.total).toBe(revenue.total);

  const spendReconciled = reconcileStateSpendingLines(spending);
  expect(spendReconciled.lines.reduce((s, l) => s + l.value, 0)).toBe(spending.total);
  expect(spendReconciled.total).toBe(spending.total);

  const reasons = buildStateBudgetBalanceReasons({
    revenueLines: revReconciled.lines.map((l) => ({
      ...l,
      label: formatStateRevenueLabel(l.key, "Federal transfers"),
    })),
    spendingLines: spendReconciled.lines,
    revenueTotal: revenue.total,
    spendingTotal: spending.total,
    netBalance: revenue.total - spending.total,
    formatMoney: (n) => `$${(n / 1_000_000).toFixed(1)}M`,
  });
  expect(reasons.reduce((s, r) => s + r.delta, 0)).toBe(revenue.total - spending.total);

  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      json: async () => ({
        budget: {
          fiscalYear: 2027,
          balance: 50_000_000,
          surplus: 7_000_000,
          revenue,
          spending,
          taxRates: {
            incomeTax: 5,
            salesTax: 6,
            domesticCorporateTax: 7,
            foreignCorporateTax: 8,
            propertyTax: 1.5,
            exciseTax: 4,
            severanceTax: 3,
            estateTax: 10,
          },
        },
        grantBreakdown: [],
      }),
    })
  );

  const { container } = render(
    <NextIntlClientProvider locale="en" messages={profileMessages}>
      <StateBudgetSection stateId="ON" countryId="CA" regionCode="ON" />
    </NextIntlClientProvider>
  );
  expect(await screen.findByText(/FY2027 Budget/)).toBeTruthy();
  expect(screen.queryByText(/State budget/)).toBeNull();
  expect(screen.getAllByText("Capital gains tax").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Excise & fuel tax").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Severance & resource tax").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Estate & inheritance tax").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Resource royalties").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Welfare & housing").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Pensions & benefits").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Environment & energy").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Industry subsidies").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Resource prospecting").length).toBeGreaterThan(0);
  expect(screen.getByTestId("state-revenue-total").textContent).toContain("Total revenue");
  expect(screen.getByTestId("state-spending-total").textContent).toContain("Total spending");
  expect(screen.getByText("Budget balance drivers")).toBeTruthy();
  expect(container.textContent).not.toMatch(/[—–]/);
});
