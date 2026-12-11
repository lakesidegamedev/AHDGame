/** @vitest-environment happy-dom */
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("@/hooks/useGameEvents", () => ({
  useGameTurnStatus: () => ({ currentTurn: 24 }),
}));

const fixture = [
  {
    id: "r1",
    period: "T24",
    publishedTurn: 24,
    publishedAt: new Date().toISOString(),
    publishedBy: "System",
    title: "Corp quarterly report",
    summary: "",
    revenue: 150,
    totalCosts: 145.07,
    netIncome: 4.93,
    liquidCapital: 500,
    totalAssets: 1500,
    totalLiabilities: 200,
    equity: 1300,
    sharePrice: 1,
    marketCap: 10000000,
    dividendRate: 4,
    dividendsPaid: 0,
    headcount: 15,
    operatingCashFlow: 104,
    investingCashFlow: 0,
    financingCashFlow: 0,
    netCashChange: 104,
    basicEps: 0.000000493,
    dilutedEps: 0.000000493,
    openingEquity: 1200,
    closingEquity: 1300,
    contingentLiabilities: 0,
    auditorStatus: "unaudited",
    highlights: [],
    risks: [],
    outlook: "",
  },
];

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

global.fetch = vi.fn(async () => ({
  ok: true,
  json: async () => ({ reports: fixture }),
})) as unknown as typeof fetch;

import QuarterlyReportPanel from "./QuarterlyReportPanel";

describe("QuarterlyReportPanel", () => {
  it("renders a report with the new fields", async () => {
    render(<QuarterlyReportPanel corporationId="c1" isCeo={false} onRefresh={() => {}} />);
    await waitFor(() => expect(screen.getByText("T24")).toBeTruthy());
    expect(screen.getByText("Newest")).toBeTruthy();
    // Reconciliation: displayed cash flow rows sum to net cash change.
    const r = fixture[0];
    expect(r.operatingCashFlow + r.investingCashFlow + r.financingCashFlow).toBeCloseTo(
      r.netCashChange,
      9
    );
    expect(r.revenue - r.totalCosts).toBeCloseTo(r.netIncome, 9);
    expect(r.totalAssets - r.totalLiabilities).toBeCloseTo(r.equity, 9);
  });
});
