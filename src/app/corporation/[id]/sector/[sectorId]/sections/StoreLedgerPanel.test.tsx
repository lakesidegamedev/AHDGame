/**
 * @vitest-environment happy-dom
 */
import type { ReactElement } from "react";
import { render as rtlRender, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import enCorporations from "../../../../../../../messages/en/corporations.json";
import { storeLedgerView } from "@/lib/stores/rules/storeLedgerView";
import { buildStockStoreLedgerView } from "@/lib/stores/rules/stock/liveAdapter";
import StoreLedgerPanel from "./StoreLedgerPanel";

function render(ui: ReactElement) {
  return rtlRender(
    <NextIntlClientProvider locale="en" messages={enCorporations}>
      {ui}
    </NextIntlClientProvider>
  );
}

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({ formatAmount: (value: number) => `M${Math.round(value)}` }),
}));

const ledger = storeLedgerView({
  turn: 9,
  turnsPerDay: 24,
  receipt: {
    store: {
      goodsBoughtWholesale: 1000,
      markupEarned: 150,
      wholesaleByCommodity: { food: 700, electronics: 300 },
    },
    profit: 30,
    labourPaid: 60,
    otherOperatingPaid: 40,
    inputsConsumed: 20,
    producedUnits: 25,
    offeredUnits: 100,
  },
});

describe("StoreLedgerPanel", () => {
  it("shows each row on its own line, and the rows add up", () => {
    render(<StoreLedgerPanel ledger={ledger} />);
    expect(screen.getByText("Revenue (goods sold to households)").nextSibling?.textContent).toBe(
      "M1150"
    );
    expect(screen.getByText("Cost of goods resold").nextSibling?.textContent).toBe("- M1000");
    expect(screen.getByText("Markup (gross profit, 15% of cost)").nextSibling?.textContent).toBe(
      "M150"
    );
    expect(screen.getByText("Running costs").nextSibling?.textContent).toBe("- M120");
    expect(screen.getByText("Profit (markup minus running costs)").nextSibling?.textContent).toBe(
      "M30"
    );
    // The page rows reconcile: revenue - cost of goods = markup; markup - running = profit.
    expect(ledger.revenue - ledger.costOfGoods).toBeCloseTo(ledger.grossProfit);
    expect(ledger.grossProfit - ledger.runningCosts).toBeCloseTo(ledger.margin);
    expect(ledger.soldToHouseholds).toBeCloseTo(ledger.goodsBoughtWholesale + ledger.markupEarned);
    expect(ledger.margin).toBeCloseTo(ledger.markupEarned - ledger.runningCosts);
    expect(ledger.runningCostRows.reduce((n, r) => n + r.value, 0)).toBeCloseTo(
      ledger.runningCosts
    );
  });

  it("says how much of the store's capacity its sales used", () => {
    render(<StoreLedgerPanel ledger={ledger} />);
    expect(screen.getByText(/Capacity used: 25%/)).toBeTruthy();
  });

  it("breaks the wholesale goods out by commodity", () => {
    render(<StoreLedgerPanel ledger={ledger} />);
    expect(screen.getByText("Food Products")).toBeTruthy();
    expect(screen.getByText("Electronics & Semiconductors")).toBeTruthy();
  });

  it("renders reconciled stock-holding ledger rows that sum strictly to operating profit", () => {
    const stockLedger = buildStockStoreLedgerView({
      turn: 42,
      turnsPerDay: 24,
      ledger: {
        storeId: "s-1",
        salesRevenue: 240,
        legacyMarkupEarned: 12,
        costOfGoodsSold: 140,
        spoilageWriteOff: 8,
        fixedRunningCost: 14,
        variableRunningCost: 16,
        outsideFreightCost: 10,
        complexityCost: 4,
        scopeAdjustment: -6,
        freightUnitsLocal: 18,
        freightUnitsInterstate: 6,
        profit: 66,
        openingStockValue: 300,
        purchases: 150,
        closingStockValue: 302,
        unitsSold: { food: 40, consumer_goods: 20 },
        unitsSpoiled: { food: 2 },
        unitsBought: { food: 42, consumer_goods: 20 },
        openingUnits: { food: 80, consumer_goods: 40 },
        closingUnits: { food: 80, consumer_goods: 40 },
      },
    });

    render(<StoreLedgerPanel ledger={ledger} stockLedger={stockLedger} />);

    expect(screen.getByText("Profit (markup minus running costs)").nextSibling?.textContent).toBe(
      "M30"
    );
    const preview = screen.getByText("Stock preview for turn 42").closest("details");
    expect(preview?.open).toBe(false);
    expect(preview?.textContent).toContain("deliveries would cost M150 this turn");
    expect(preview?.textContent).toContain("leave M90 before running costs");
    expect(screen.getByText((text) => text.startsWith("Households pay the supplier"))).toBeTruthy();
    expect(preview?.textContent).toContain("separate from company earnings");
    expect(screen.getByText("Shelf sales revenue").nextSibling?.textContent).toBe("M240");
    expect(screen.getByText("Transition pass-through markup").nextSibling?.textContent).toBe("M12");
    expect(screen.getByText("Single-sector focus credit").nextSibling?.textContent).toBe("M6");
    expect(screen.getByText("Operating profit").nextSibling?.textContent).toBe("M66");
    const rowSum = stockLedger.rows.reduce((sum, r) => sum + r.value, 0);
    expect(rowSum).toBeCloseTo(stockLedger.operatingProfit, 6);
  });
});
