import { describe, expect, it, vi } from "vitest";
import { settleWithinProducerCredit } from "./creditClearing";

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
});
