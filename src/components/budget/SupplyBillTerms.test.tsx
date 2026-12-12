/** @vitest-environment happy-dom */
import type { ReactElement } from "react";
import { cleanup, fireEvent, render as rtlRender, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import enAppropriations from "../../../messages/en/appropriations.json";
import type { SupplyPlan } from "@/lib/appropriations/rules";
import {
  buildSupplyStatement,
  projectSupplyStatement,
  type StatementInputLine,
} from "@/lib/appropriations/rules/statement";
import { SupplyBillTerms } from "./SupplyBillTerms";

function render(ui: ReactElement) {
  return rtlRender(ui, {
    wrapper: ({ children }) => (
      <NextIntlClientProvider locale="en" messages={enAppropriations}>
        {children}
      </NextIntlClientProvider>
    ),
  });
}

afterEach(cleanup);

const departments = Array.from({ length: 90 }, (_, i): StatementInputLine => ({
  id: `grant-${i + 1}`,
  programId: `grant-${i + 1}`,
  title: `Grant program ${i + 1}`,
  category: "Public services",
  kind: "annual",
  source: "program",
  baselineAnnual: 100,
  fixed: false,
}));
const book = buildSupplyStatement({
  book: {
    basis: "national-budget",
    baselineTotal: 9800,
    lines: [
      ...departments,
      {
        id: "pension",
        programId: "pension",
        title: "Retirement benefits",
        category: "Benefits",
        kind: "standing",
        source: "program",
        baselineAnnual: 500,
        fixed: true,
      },
      {
        id: "debt",
        programId: null,
        title: "Debt interest",
        category: "Debt service",
        kind: "external",
        source: "obligation",
        baselineAnnual: 300,
        fixed: true,
      },
      {
        id: "zero",
        programId: null,
        title: "Reserve appropriation",
        category: "Reserves",
        kind: "unitemized",
        source: "reconciliation",
        baselineAnnual: 0,
        fixed: true,
      },
      {
        id: "outreach",
        programId: "outreach",
        title: "Outreach authorization",
        category: "Community services",
        kind: "unpriced",
        source: "unpriced",
        baselineAnnual: null,
        fixed: false,
      },
    ],
  },
  currencyCode: "USD",
  fiscalYear: 2027,
  turn: 20,
  startTurn: 1,
  fiscalStart: 1,
});

describe("filed spending statement", () => {
  it("opens on every spending line, including renewals, protected and separate obligations", () => {
    const plan: SupplyPlan = {
      kind: "annual",
      periodStart: 49,
      lines: [{ programId: "grant-89", percent: 60 }],
    };
    render(<SupplyBillTerms plan={plan} statement={projectSupplyStatement(book, plan)} />);
    expect(screen.getByText(/Showing 94 of 94 funding lines/)).toBeTruthy();
    expect(screen.getByText(/Fiscal year 2028/, { selector: "p.text-body-sm" })).toBeTruthy();
    expect(screen.getByText("Grant program 90")).toBeTruthy();
    expect(screen.getByText("Retirement benefits")).toBeTruthy();
    expect(screen.getByText("Debt interest")).toBeTruthy();
    expect(screen.getByText("$9,760", { selector: "dd" })).toBeTruthy();
    expect(
      screen.getByText("Change from renewing existing rates").nextElementSibling?.textContent
    ).toBe("-$40");
    expect(screen.getByText("-$40 vs renewal")).toBeTruthy();
    const reserve = screen.getByRole("rowheader", { name: /Reserve appropriation/ }).closest("tr")!;
    const unpriced = screen
      .getByRole("rowheader", { name: /Outreach authorization/ })
      .closest("tr")!;
    expect(within(reserve).getAllByText("$0").length).toBeGreaterThan(0);
    expect(within(unpriced).getAllByText("Unavailable").length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Show funding lines"), { target: { value: "changed" } });
    expect(screen.getByText(/Showing 1 of 94 funding lines/)).toBeTruthy();
    expect(screen.getByText("Grant program 89")).toBeTruthy();
    expect(screen.queryByText("Grant program 90")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all lines" }));
    expect(screen.getByText("Grant program 90")).toBeTruthy();
  });

  it("renders four-year omnibus rules, no-amendments callout, and four-year spending schedule", () => {
    const plan: SupplyPlan = {
      kind: "omnibus",
      durationYears: 4,
      periodStart: 49,
      escalation: { mode: "preset", annualPercent: 10 },
      lines: [{ programId: "grant-1", percent: 150 }],
    };
    const projected = projectSupplyStatement(book, plan);
    render(<SupplyBillTerms plan={plan} statement={projected} />);
    expect(screen.getByText(/Four-year federal omnibus appropriations bill\./)).toBeTruthy();
    expect(
      screen.getByText(/Majority Leaders may independently amend spending levels/)
    ).toBeTruthy();
    expect(screen.getByText(/Four-year omnibus spending projection/)).toBeTruthy();
    expect(screen.getByText(/Auto-increase at \+10% per year/)).toBeTruthy();
    expect(
      screen.getByText("Proposed Year 1", { selector: "dt" }).nextElementSibling?.textContent
    ).toBe("$9,850");
    expect(
      screen.getByText("Four-year total", { selector: "dt" }).nextElementSibling?.textContent
    ).toBe(
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      }).format(projected.multiYearSchedule!.fourYearTotal!)
    );
  });

  it("describes a continuation's amounts as annualized and retains its full schedule", () => {
    const plan: SupplyPlan = { kind: "continuation", periodStart: 1, lines: [] };
    render(<SupplyBillTerms plan={plan} statement={projectSupplyStatement(book, plan)} />);
    expect(screen.getByText(/Amounts are annualized/)).toBeTruthy();
    expect(screen.getByText("Grant program 90")).toBeTruthy();
    expect(screen.getAllByText("$9,800", { selector: "dd" })).toHaveLength(3);
  });

  it("shows the actual filed rates on bills that predate financial statements", () => {
    render(
      <SupplyBillTerms
        plan={{
          kind: "annual",
          periodStart: 49,
          lines: [{ programId: "grant", title: "Research grant", percent: 60 }],
        }}
      />
    );
    expect(screen.getByText(/Research grant: 60%/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Government spending statement" })).toBeNull();
  });
});

it("keeps a legacy federal package's filed schedule and total separate from the rest of government", () => {
  const pricedBook = {
    ...book,
    lines: book.lines.filter((line) => line.baselineAnnual !== null),
  };
  const plan: SupplyPlan = {
    kind: "annual",
    periodStart: 49,
    packageId: "financial-services",
    lines: [],
  };
  render(<SupplyBillTerms plan={plan} statement={projectSupplyStatement(pricedBook, plan)} />);
  expect(screen.getByRole("heading", { name: "Bill spending statement" })).toBeTruthy();
  expect(screen.getByText("Financial Services and General Government.")).toBeTruthy();
  expect(screen.queryByText("Debt interest")).toBeNull();
  expect(screen.queryByText("Retirement benefits")).toBeNull();
  expect(screen.getByText("Proposed", { selector: "dt" }).nextElementSibling?.textContent).toEqual(
    "$9,000"
  );
});
