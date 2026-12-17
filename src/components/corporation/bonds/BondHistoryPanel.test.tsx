/** @vitest-environment happy-dom */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import BondHistoryPanel from "./BondHistoryPanel";

const { useBondHistory } = vi.hoisted(() => ({ useBondHistory: vi.fn() }));

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    resolveDisplayAt: (value: number) => ({ value: value * 2, symbol: "A" }),
  }),
}));
vi.mock("@/components/time/LocalTime", () => ({ LocalTime: () => <time>date</time> }));
vi.mock("./hooks/useBondHistory", () => ({ useBondHistory }));

function mockHistory(entries: { amount: number; anchorAmount: number; currencyCode: string }[]) {
  useBondHistory.mockReturnValue({
    entries: entries.map((entry, index) => ({
      id: String(index),
      type: "bond_coupon",
      turn: 40,
      createdAt: "2000-01-01T00:00:00.000Z",
      ...entry,
    })),
    pageCount: 1,
    totalTurns: 1,
    windowTurns: 48,
    serverPage: 1,
    loading: false,
    error: null,
  });
}

describe("BondHistoryPanel", () => {
  it("shows the turn net in the display currency, with no ₳", () => {
    mockHistory([
      { amount: 120, anchorAmount: 120, currencyCode: "GBP" },
      { amount: -20, anchorAmount: -20, currencyCode: "GBP" },
    ]);
    const { container } = render(<BondHistoryPanel corpId="c1" />);
    expect(screen.getByText("+A200")).toBeTruthy();
    expect(container.textContent).not.toContain("₳");
  });

  it.each([
    [-1_234.567, "-1,234.57 XTS", "-A2.5K"],
    [2.5, "+2.50 XTS", "+A5"],
    [-0.001, "0.00 XTS", "A0"],
    [0, "0.00 XTS", "A0"],
    [NaN, "\u2014 XTS", "\u2014"],
    [Infinity, "\u2014 XTS", "\u2014"],
    [-Infinity, "\u2014 XTS", "\u2014"],
  ])("formats the native and display amounts for %s", (amount, native, display) => {
    mockHistory([{ amount, anchorAmount: amount, currencyCode: "XTS" }]);
    render(<BondHistoryPanel corpId="c1" />);
    expect(screen.getByText(display)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Turn 40" }));
    const events = screen.getByText("Coupon received").closest("tr")!;
    expect(within(events).getByText(native)).toBeTruthy();
  });
});
