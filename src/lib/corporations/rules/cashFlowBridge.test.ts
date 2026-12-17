import { describe, expect, it } from "vitest";
import { reconcileLastTurn } from "./lastTurnReconciliation";
import { buildCashFlowBridge, classifyCashFlowLine } from "./cashFlowBridge";

describe("buildCashFlowBridge", () => {
  it("groups cash lines into operating, investing, and financing and reconciles to closing and live cash", () => {
    const rec = reconcileLastTurn(
      {
        turn: 508,
        revenue: 400_000_000,
        totalCosts: 120_000_000,
        retained: 272_893_659,
        dividendPaid: 0,
        tax: 7_106_341,
        cashBefore: 782_375_202,
        cashAfter: 983_624_948,
        cashNow: 730_930_434,
      },
      [
        { type: "corp_capacity_build", amount: -62_686_762 },
        { type: "bank_loan_repayment", amount: -8_920_474 },
      ]
    );

    const bridge = buildCashFlowBridge(rec);

    expect(bridge.operatingLines).toEqual([
      { key: "retained", label: "Retained income", amount: 272_893_659 },
    ]);
    expect(bridge.investingLines).toEqual([
      { key: "construction", label: "Construction spending", amount: -62_686_762 },
    ]);
    expect(bridge.financingLines).toEqual([
      { key: "bank_loan_repay", label: "Bank loan repayments", amount: -8_920_474 },
    ]);
    expect(bridge.unitemised?.amount).toBe(-36_677);

    // Every visible group sums exactly to net turn change and closes opening -> closing cash.
    expect(bridge.summedFlows).toBe(bridge.netTurnChange);
    expect(bridge.openingCash! + bridge.summedFlows).toBe(bridge.closingCash);

    // Closing cash + post-close delta reconciles exactly to live cash.
    expect(bridge.sinceCloseDelta).toBe(-252_694_514);
    expect(bridge.closingCash + bridge.sinceCloseDelta!).toBe(bridge.liveCashNow);
  });

  it("places operating extras such as fines in operating and classifies investing/financing keys", () => {
    expect(classifyCashFlowLine("construction")).toBe("investing");
    expect(classifyCashFlowLine("tech")).toBe("investing");
    expect(classifyCashFlowLine("bond_repay")).toBe("financing");
    expect(classifyCashFlowLine("share_issue")).toBe("financing");
    expect(classifyCashFlowLine("fine")).toBe("operating");
    expect(classifyCashFlowLine("supply_agreement")).toBe("operating");
  });

  it("handles unknown opening cash and omitted live cash cleanly", () => {
    const rec = reconcileLastTurn(
      {
        turn: 1,
        revenue: 1000,
        totalCosts: 600,
        retained: 400,
        dividendPaid: 0,
        tax: 0,
        cashBefore: null,
        cashAfter: 5000,
      },
      [{ type: "corp_fine", amount: -50 }]
    );

    const bridge = buildCashFlowBridge(rec);
    expect(bridge.openingCash).toBeNull();
    expect(bridge.netTurnChange).toBeNull();
    expect(bridge.liveCashNow).toBeNull();
    expect(bridge.sinceCloseDelta).toBeNull();
    expect(bridge.operatingTotal).toBe(350);
  });
});
