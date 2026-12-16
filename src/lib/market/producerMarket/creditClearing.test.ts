import { describe, expect, it, vi } from "vitest";
import { settlePreparedCompactWithinCredit, settleWithinProducerCredit } from "./creditClearing";
import { planningCreditCutter } from "./planningCreditClosure";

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

  it("notifies onClearCredit when fallback deletion clears individual or all lines", () => {
    const credit: Record<string, number> = { buyer: 10, helper: 5 };
    const cleared: string[] = [];
    const cut = vi.fn(() => true);
    const creditTrial = vi
      .fn()
      .mockReturnValueOnce([{ id: "buyer", cash: -2 }])
      .mockReturnValueOnce([{ id: "buyer", cash: -2 }])
      .mockReturnValueOnce([{ id: "buyer", cash: -2 }])
      .mockReturnValueOnce([{ id: "buyer", cash: -2 }])
      .mockReturnValueOnce([{ id: "buyer", cash: -2 }]);
    const fullTrial = vi.fn(() => ({ accounts: [{ id: "buyer", cash: 0 }] }));

    settleWithinProducerCredit(fullTrial, creditTrial, credit, cut, {
      onClearCredit: (id) => cleared.push(id),
    });

    expect(credit).toEqual({});
    expect(cleared).toEqual(["buyer", "helper"]);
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
