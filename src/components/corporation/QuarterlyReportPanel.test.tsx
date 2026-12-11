/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import QuarterlyReportPanel, { type QuarterlyReport } from "./QuarterlyReportPanel";
import corpMessages from "../../../messages/en/corporations.json";

vi.mock("next-intl", () => ({
  useTranslations: (ns?: string) => (key: string, values?: Record<string, string | number>) => {
    const parts = ns ? [...ns.split("."), key] : [key];
    let node: unknown = corpMessages;
    for (const part of parts) {
      if (node && typeof node === "object" && part in node) {
        node = (node as Record<string, unknown>)[part];
      } else {
        return key;
      }
    }
    let text = typeof node === "string" ? node : key;
    if (values) {
      for (const [k, v] of Object.entries(values)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
      if (text.includes("plural")) {
        const count = Number(values.count ?? 0);
        text = count === 1 ? "1 filing" : `${count} filings`;
      }
    }
    return text;
  },
}));

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (n: number) => `$${Math.round(n).toLocaleString("en-US")}`,
    formatFull: (n: number) => `$${Math.round(n).toLocaleString("en-US")}.00`,
    formatListingPrice: (n: number) => `$${n.toFixed(2)}`,
    formatPrice: (n: number) => `$${n.toFixed(2)}`,
    toInternalFrom: (n: number) => n,
  }),
}));

const sampleReport = (overrides: Partial<QuarterlyReport> = {}): QuarterlyReport => ({
  id: "r1",
  period: "T564",
  publishedTurn: 564,
  publishedAt: "2026-12-10T00:00:00Z",
  publishedBy: "System",
  title: "Cobalt Finch Geological Works quarterly report",
  summary: "",
  revenue: 1_200_000,
  totalCosts: 900_000,
  netIncome: 300_000,
  liquidCapital: 450_000,
  totalAssets: 5_000_000,
  totalLiabilities: 1_000_000,
  equity: 4_000_000,
  sharePrice: 24.5,
  marketCap: 24_500_000,
  dividendRate: 5,
  dividendsPaid: 15_000,
  headcount: 140,
  highlights: ["Strong ore shipments"],
  risks: ["Freight bottleneck"],
  outlook: "Steady growth expected.",
  ...overrides,
});

describe("QuarterlyReportPanel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("hides empty state for non-CEOs when no filings exist", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ reports: [] }),
      })
    );

    const { container } = render(
      <QuarterlyReportPanel corporationId="c1" isCeo={false} liquidCurrencyCode="USD" />
    );

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
    expect(container.firstChild).toBeNull();
  });

  it("shows headline KPIs immediately without redundant turn prefix and expands full statement", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ reports: [sampleReport()] }),
      })
    );

    render(<QuarterlyReportPanel corporationId="c1" isCeo={false} liquidCurrencyCode="USD" />);

    expect(await screen.findByText("Cobalt Finch Geological Works quarterly report")).toBeTruthy();
    expect(screen.getByText("$1,200,000")).toBeTruthy();
    expect(screen.getByText("+$300,000")).toBeTruthy();
    expect(screen.getByText("$4,000,000")).toBeTruthy();
    expect(screen.getByText("$24,500,000")).toBeTruthy();
    // Period T564 already carries the turn, so attribution should not repeat "T564 · System".
    expect(screen.queryByText("T564 · System")).toBeNull();
    expect(screen.getByText("System")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Full statement" }));
    expect(screen.getByText("Strong ore shipments")).toBeTruthy();
    expect(screen.getByText("Freight bottleneck")).toBeTruthy();
    expect(screen.getByText("Steady growth expected.")).toBeTruthy();
  });

  it("switches between Latest and Compare views when multiple filings exist", async () => {
    const r1 = sampleReport({ id: "r1", period: "T564", publishedTurn: 564, revenue: 1_200_000 });
    const r2 = sampleReport({ id: "r2", period: "T552", publishedTurn: 552, revenue: 950_000 });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ reports: [r1, r2] }),
      })
    );

    render(<QuarterlyReportPanel corporationId="c1" isCeo={true} liquidCurrencyCode="USD" />);

    expect(await screen.findByText("$1,200,000")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Compare" }));
    expect(screen.getByText("$950,000")).toBeTruthy();
    expect(screen.getByText("$1,200,000")).toBeTruthy();
  });
});
