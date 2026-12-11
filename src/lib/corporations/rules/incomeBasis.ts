/** Read settled retained income and its payout together, or label the projected basis. */
export function corpIncomeBasis(f: {
  income: number;
  realizedIncome?: number;
  realizedDividendPaid?: number;
  dividendDistribution: number;
}): { netIncome: number; retained: number; dividendPaid: number; isRealized: boolean } {
  if (typeof f.realizedIncome === "number") {
    const dividendPaid = Math.max(0, f.realizedDividendPaid ?? 0);
    return {
      netIncome: f.realizedIncome + dividendPaid,
      retained: f.realizedIncome,
      dividendPaid,
      isRealized: true,
    };
  }
  const dividendPaid = Math.max(0, f.dividendDistribution);
  return {
    netIncome: f.income,
    retained: f.income - dividendPaid,
    dividendPaid,
    isRealized: false,
  };
}

export interface BondCouponSettlementStatus {
  kind: "arrears" | "new_holdings" | "paid";
  settledDaily: number;
  expectedDaily: number;
  unpaidDaily: number;
  turn?: number;
}

/**
 * Compare last turn's settled bond coupon cash against what was owed or
 * projected so UI surfaces explain why recorded net income trails forecast
 * when an issuer is in arrears or holdings changed mid-turn.
 */
export function bondCouponSettlementStatus(f: {
  bondCouponIncome: number;
  realizedBondCouponIncome?: number;
  realizedBondCouponExpected?: number;
  realizedIncomeTurn?: number;
}): BondCouponSettlementStatus | null {
  if (
    typeof f.realizedBondCouponIncome !== "number" ||
    !Number.isFinite(f.realizedBondCouponIncome)
  ) {
    return null;
  }
  const settled = Math.max(0, f.realizedBondCouponIncome);
  const expected =
    typeof f.realizedBondCouponExpected === "number" &&
    Number.isFinite(f.realizedBondCouponExpected)
      ? Math.max(0, f.realizedBondCouponExpected)
      : 0;
  const projected = Number.isFinite(f.bondCouponIncome) ? Math.max(0, f.bondCouponIncome) : 0;
  if (expected > 0 && settled < expected * 0.99 && expected - settled >= 1) {
    return {
      kind: "arrears",
      settledDaily: settled,
      expectedDaily: expected,
      unpaidDaily: expected - settled,
      turn: f.realizedIncomeTurn,
    };
  }
  if (projected > 0 && settled < projected * 0.99 && projected - settled >= 1) {
    return {
      kind: "new_holdings",
      settledDaily: settled,
      expectedDaily: projected,
      unpaidDaily: projected - settled,
      turn: f.realizedIncomeTurn,
    };
  }
  return {
    kind: "paid",
    settledDaily: settled,
    expectedDaily: expected > 0 ? expected : projected,
    unpaidDaily: 0,
    turn: f.realizedIncomeTurn,
  };
}
