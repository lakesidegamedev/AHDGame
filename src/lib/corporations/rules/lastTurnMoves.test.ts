import { describe, expect, it } from "vitest";
import { explainProfitMove, explainSharePriceMove, type MoveRow } from "./lastTurnMoves";

const row = (turn: number, extra: Partial<MoveRow> = {}): MoveRow => ({
  turn,
  currencyCode: "USD",
  sharePrice: 10,
  revenue: 1000,
  totalCosts: 600,
  corporateTaxPaid: 100,
  income: 300,
  ...extra,
});
const parts = { cash: 2, sites: 5, holdings: 0, debt: -1, earnings: 3, growth: 1 };
const sum = (reasons: { delta: number }[]) => reasons.reduce((total, r) => total + r.delta, 0);

describe("last turn moves", () => {
  it("splits a profit move into recorded parts that add up", () => {
    const move = explainProfitMove(
      row(1),
      row(2, {
        revenue: 1200,
        totalCosts: 750,
        corporateTaxPaid: 110,
        income: 320,
        settledBankLoanInterestPaid: 30,
      })
    );
    expect(move?.total).toBe(-10);
    expect(sum(move!.reasons)).toBeCloseTo(-10);
    expect(move!.reasons.find((r) => r.label === "Interest paid")?.delta).toBe(-30);
  });

  it("adds a dividend back, so paying shareholders is not a profit fall", () => {
    expect(
      explainProfitMove(row(1), row(2, { income: 200, dividendPaidPerTurn: 100 }))?.total
    ).toBe(0);
  });

  it("names what the price limit held back", () => {
    const move = explainSharePriceMove(
      row(1, { sharePriceParts: parts }),
      row(2, { sharePrice: 13.5, sharePriceParts: { ...parts, earnings: 9 } })
    );
    expect(move?.reasons).toMatchObject([
      { label: "Earnings", delta: 6 },
      { label: "Price limits", delta: -2.5 },
    ]);
  });

  it("stays quiet across a gap, a currency change or unrecorded parts", () => {
    expect(explainProfitMove(row(1), row(3))).toBeNull();
    expect(explainProfitMove(row(1), row(2, { currencyCode: "GBP" }))).toBeNull();
    expect(explainSharePriceMove(row(1), row(2))).toBeNull();
  });
});
