/** @vitest-environment happy-dom */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FinancialLedgerAdminPanel } from "./FinancialLedgerAdminPanel";

vi.mock("@/components/time/LocalTime", () => ({ LocalTime: () => <time>Stub</time> }));

afterEach(() => vi.unstubAllGlobals());

it("formats ledger amounts while keeping the currency in its own column", async () => {
  const values = [1_250.5, -12.345, -0.001, 0, NaN, Infinity, -Infinity];
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        entries: values.map((amount, index) => ({
          _id: String(index),
          amount,
          balanceAfter: index === 0 ? 123.456 : Infinity,
          currencyCode: "GBP",
          subjectName: `Account ${index}`,
          subjectType: "character",
          turn: 1,
          type: "transfer",
        })),
        hasMore: false,
      }),
    })
  );

  render(<FinancialLedgerAdminPanel />);
  await screen.findByText("Account 0");

  for (const [index, expected] of [
    "+1,250.5",
    "-12.35",
    "0",
    "0",
    "\u2014",
    "\u2014",
    "\u2014",
  ].entries()) {
    const row = screen.getByRole("row", { name: new RegExp(`Account ${index}`) });
    const currencyCell = within(row).getByRole("cell", { name: "GBP" });
    expect(currencyCell.previousElementSibling?.textContent).toBe(expected);
  }

  fireEvent.click(screen.getByText("Account 0"));
  expect(screen.getByText("123.456 GBP")).toBeTruthy();
  fireEvent.click(screen.getByText("Account 1"));
  expect(screen.getByText("\u2014 GBP")).toBeTruthy();
});
