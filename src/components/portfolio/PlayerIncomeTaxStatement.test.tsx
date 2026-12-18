/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../messages/en/profile.json";
import { PlayerIncomeTaxStatement } from "./PlayerIncomeTaxStatement";
import type { PlayerTaxStatement } from "@/lib/budget/playerIncomeTaxSummary";

afterEach(cleanup);

const statement: PlayerTaxStatement = {
  initialTier: "high",
  currentTier: "low",
  unpaidTaxAnchor: 0,
  assessments: [
    {
      turn: 741,
      taxKind: "capitalGains",
      gross: 17904.38,
      tax: 4475,
      net: 13429.38,
      paidTax: 4475,
      remainingTax: 0,
      collectedTurn: 741,
      withheldAtSource: true,
      pending: false,
      currency: "USD",
    },
    {
      turn: 740,
      taxKind: "income",
      gross: 0,
      tax: 0,
      net: 0,
      paidTax: 0,
      remainingTax: 0,
      pending: false,
      currency: "USD",
    },
  ],
};

function show(value: PlayerTaxStatement) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PlayerIncomeTaxStatement statement={value} />
    </NextIntlClientProvider>
  );
}

describe("player income tax statement", () => {
  it("renders one stacked card per assessment for phones", () => {
    show(statement);
    const cards = screen.getByTestId("income-tax-cards");
    const rows = within(cards).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    const first = within(rows[0]!);
    expect(first.getByText("Turn 741")).toBeTruthy();
    expect(first.getByText("Gross income")).toBeTruthy();
    expect(first.getByText("Still owed")).toBeTruthy();
    expect(first.getByText("Last collection turn")).toBeTruthy();
    expect(first.getByText("Withheld at sale")).toBeTruthy();
  });

  it("keeps a padded, right-aligned table for wider screens", () => {
    show(statement);
    const table = screen.getByRole("table");
    expect(table.className).toContain("min-w-[640px]");
    expect(table.closest("div")?.className).toContain("overflow-x-auto");
    expect(within(table).getAllByRole("columnheader")).toHaveLength(8);
    expect(within(table).getAllByRole("row")).toHaveLength(3);
  });

  it("shows the empty state when there are no assessments", () => {
    show({ ...statement, assessments: [] });
    expect(screen.getByText("No income-tax assessments yet.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
