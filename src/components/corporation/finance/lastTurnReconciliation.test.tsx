/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../messages/en/corporations.json";
import de from "../../../../messages/de/corporations.json";
import { render as rtlRender, screen } from "@testing-library/react";
import { LastTurnReconciliation, costChangeNote } from "./LastTurnReconciliation";
import { reconcileLastTurn } from "@/lib/corporations/rules/lastTurnReconciliation";

function render(view: React.ReactElement, locale = "en") {
  return rtlRender(
    <NextIntlClientProvider locale={locale} messages={locale === "de" ? de : en}>
      {view}
    </NextIntlClientProvider>
  );
}

const fmt = (n: number) => `$${Math.round(n)}`;
const fmtSigned = (n: number) => `${n < 0 ? "-" : "+"}$${Math.abs(Math.round(n))}`;

describe("LastTurnReconciliation", () => {
  it.each([
    ["en", "Construction spending", "Construction currency conversion fees"],
    ["de", "Bauausgaben", "Währungsumrechnungsgebühren für Bauvorhaben"],
  ])("labels construction and its separate exchange fee in %s", (locale, amount, fee) => {
    const data = reconcileLastTurn(
      {
        turn: 125,
        revenue: 220_112,
        totalCosts: 208_389,
        previousCosts: 155_298,
        retained: 8_241,
        dividendPaid: 434,
        tax: 3_048,
        cashAfter: 3_328_217,
        cashBefore: 3_580_855,
      },
      [
        { type: "corp_capacity_build", amount: -260_869 },
        { type: "corp_capacity_build_fx_fee", amount: -10 },
      ]
    );
    render(<LastTurnReconciliation data={data} fmt={fmt} fmtSigned={fmtSigned} />, locale);
    expect(screen.getByText(amount)).toBeTruthy();
    expect(screen.getByText(fee)).toBeTruthy();
    expect(screen.getByText("-$10")).toBeTruthy();
    expect(screen.getByText("-$260869")).toBeTruthy();
    expect(screen.getByText(/-\$252638 on the turn/)).toBeTruthy();
    expect(screen.getByText(/up 34% on the turn before/)).toBeTruthy();
    expect(screen.queryByText("Other movements, not itemised")).toBeNull();
  });
});

describe("cost drivers in the recorded section", () => {
  const breakdown = (wages: number) => ({
    wages,
    inputs: 100,
    maintenance: 50,
    managementOverhead: 0,
    dominanceCost: 0,
    freight: 0,
    budgets: 0,
    other: 0,
  });
  const base = {
    turn: 125,
    revenue: 1000,
    retained: 0,
    dividendPaid: 0,
    tax: 0,
    cashAfter: 1,
    cashBefore: 1,
  };

  it("names wages and headcount when categories were recorded", () => {
    const data = reconcileLastTurn(
      {
        ...base,
        totalCosts: 250,
        previousCosts: 200,
        costBreakdown: breakdown(100),
        previousCostBreakdown: breakdown(50),
        headcount: 2070,
        previousHeadcount: 1505,
      },
      []
    );
    render(<LastTurnReconciliation data={data} fmt={fmt} fmtSigned={fmtSigned} />);
    expect(screen.getByText("Wages up 100%, headcount 1,505 to 2,070")).toBeTruthy();
  });

  it("says only the total is known on older rows", () => {
    const data = reconcileLastTurn({ ...base, totalCosts: 250, previousCosts: 200 }, []);
    render(<LastTurnReconciliation data={data} fmt={fmt} fmtSigned={fmtSigned} />);
    expect(screen.getByText(/not recorded for one of these turns/)).toBeTruthy();
  });
});

describe("costChangeNote", () => {
  it("stays quiet for small moves and unknown history", () => {
    expect(costChangeNote(105, 100)).toBeUndefined();
    expect(costChangeNote(100, null)).toBeUndefined();
  });
});

it("describes incomplete evidence without claiming that no ledger record exists", () => {
  const data = reconcileLastTurn(
    {
      turn: 1,
      revenue: 100,
      totalCosts: 0,
      retained: 100,
      dividendPaid: 0,
      tax: 0,
      cashBefore: 1000,
      cashAfter: 900,
    },
    []
  );
  data.cash.evidence = { boundary: "estimated", unconvertedMovements: 2 };
  render(<LastTurnReconciliation data={data} fmt={fmt} fmtSigned={fmtSigned} />);
  expect(screen.getByText("Cash change not reconciled by this view")).toBeTruthy();
  expect(screen.getByText(/Snapshot timing is estimated/)).toBeTruthy();
  expect(screen.getByText(/2 cash movements could not be converted/)).toBeTruthy();
  expect(screen.queryByText("Cash change with no ledger record")).toBeNull();
});

it("keeps a historical receipt in its recorded currency after the live corporation changes currency", () => {
  const data = reconcileLastTurn(
    {
      turn: 1,
      revenue: 23,
      totalCosts: 0,
      retained: 23,
      dividendPaid: 0,
      tax: 0,
      cashBefore: 1000,
      cashAfter: 1023,
    },
    []
  );
  data.reportingCurrency = "CAD";
  const { container } = render(
    <LastTurnReconciliation data={data} fmt={(n) => `USD ${n}`} fmtSigned={(n) => `USD ${n}`} />
  );
  expect(container.textContent).toContain("CA$23");
  expect(container.textContent).not.toContain("USD");
});
