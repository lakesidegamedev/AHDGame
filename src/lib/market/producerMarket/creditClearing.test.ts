import { describe, expect, it, vi } from "vitest";
import { settlePreparedCompactWithinCredit, settleWithinProducerCredit } from "./creditClearing";
import { closePlanningCredit, planningCreditCutter } from "./planningCreditClosure";

describe("producer credit clearing", () => {
  it("uses the full trial directly when credit is already clean", () => {
    const fullTrial = vi.fn(() => ({ accounts: [{ id: "buyer", cash: 2 }] }));
    const creditTrial = vi.fn(() => [{ id: "buyer", cash: 2 }]);
    const cut = vi.fn(() => false);
    expect(
      settleWithinProducerCredit(fullTrial, creditTrial, { buyer: 10 }, cut, {
        creditLikelyClean: true,
      })
    ).toEqual(fullTrial.mock.results[0].value);
    expect(fullTrial).toHaveBeenCalledTimes(1);
    expect(creditTrial).not.toHaveBeenCalled();
  });

  it("retries a full trial that still needs a credit cut", () => {
    const fullTrial = vi
      .fn()
      .mockReturnValueOnce({ accounts: [{ id: "buyer", cash: -2 }] })
      .mockReturnValue({ accounts: [{ id: "buyer", cash: 0 }] });
    const creditTrial = vi.fn(() => [{ id: "buyer", cash: 0 }]);
    const cut = vi.fn((_id: string, cash: number) => cash < 0);
    settleWithinProducerCredit(fullTrial, creditTrial, { buyer: 10 }, cut, {
      creditLikelyClean: true,
    });
    expect(fullTrial).toHaveBeenCalledTimes(2);
    expect(creditTrial).toHaveBeenCalledTimes(1);
  });

  it("clears only the line that stays short and leaves a balanced company alone", () => {
    const credit: Record<string, number> = { buyer: 10, helper: 5 };
    const cleared: string[] = [];
    const creditTrial = vi.fn(() => [
      { id: "buyer", cash: credit.buyer == null ? 0 : -2 },
      { id: "helper", cash: 0 },
    ]);
    const fullTrial = vi.fn(() => ({ accounts: creditTrial() }));

    settleWithinProducerCredit(fullTrial, creditTrial, credit, (_id, cash) => cash < 0, {
      onClearCredit: (id) => cleared.push(id),
    });

    expect(credit).toEqual({ helper: 5 });
    expect(cleared).toEqual(["buyer"]);
  });

  it.each([true, false])(
    "follows a cleared line to the supplier it leaves short (credit pass: %s)",
    (hasCreditPass) => {
      const credit: Record<string, number> = { buyer: 10, supplier: 5, helper: 5 };
      const balances = () => [
        { id: "buyer", cash: credit.buyer == null ? 0 : -2 },
        { id: "supplier", cash: credit.buyer == null && credit.supplier != null ? -1 : 0 },
        { id: "helper", cash: 0 },
      ];
      const settled = settleWithinProducerCredit(
        () => ({ accounts: balances() }),
        hasCreditPass ? balances : undefined,
        credit,
        (_id, cash) => cash < 0
      );

      expect(credit).toEqual({ helper: 5 });
      expect(settled.accounts.every((account) => account.cash >= 0)).toBe(true);
    }
  );

  it("keeps every balanced line when planning cannot close a short one", () => {
    const credit: Record<string, number> = { buyer: 1e6, helper: 5 };
    const setAccountCredit = vi.fn();
    const closed = closePlanningCredit(
      {
        creditAccounts: [
          { id: "buyer", index: 0 },
          { id: "helper", index: 1 },
        ],
        settlePlanningCreditPass: () => ({ accountCash: (index) => (index === 0 ? -1 : 0) }),
        setAccountCredit,
      },
      credit,
      planningCreditCutter(credit, new Set()),
      vi.fn()
    );

    expect(closed).toBe(false);
    expect(credit.helper).toBe(5);
    expect(credit.buyer).toBeGreaterThan(0);
    expect(credit.buyer).toBeLessThan(1e6);
    expect(setAccountCredit.mock.calls.every(([index]) => index === 0)).toBe(true);
  });

  it("shrinks a line in the billions that is short by a rounding error", () => {
    const credit: Record<string, number> = { buyer: 38e9 };
    expect(planningCreditCutter(credit, new Set())("buyer", -1e-7)).toBe(true);
    expect(credit.buyer).toBeLessThan(38e9);
    expect(credit.buyer).toBeGreaterThan(38e9 - 1);
  });

  it("reads only the accepted compact pass and retains its seeded fills", () => {
    const result = { seededFills: new Map([["order", { units: 1, cost: 2 }]]) };
    const ready = {
      creditAccounts: [{ id: "buyer", index: 3 }],
      settleCreditPass: vi
        .fn()
        .mockReturnValueOnce({ accountCash: () => -2 })
        .mockReturnValue({ accountCash: () => 0 }),
      readLastCompactPreviewPass: vi.fn(() => result),
    };
    const credit = { buyer: 10 };
    const cut = planningCreditCutter(credit, new Set(), 0);
    const onPass = vi.fn();
    expect(settlePreparedCompactWithinCredit(ready, true, true, credit, cut, vi.fn(), onPass)).toBe(
      result
    );
    expect(credit.buyer).toBeLessThan(8);
    expect(ready.settleCreditPass.mock.calls).toEqual([[true], [true]]);
    expect(onPass).toHaveBeenCalledTimes(2);
    expect(ready.readLastCompactPreviewPass).toHaveBeenCalledTimes(1);
  });

  it("cuts sub-1e-9 negative float dust when threshold is 0", () => {
    const credit: Record<string, number> = { buyer: 10 };
    const dirtyIds = new Set<string>();
    const cut = planningCreditCutter(credit, dirtyIds, 0);

    expect(cut("buyer", -1e-11)).toBe(true);
    expect(dirtyIds.has("buyer")).toBe(true);
    expect(credit.buyer).toBeLessThan(10);
  });
});
