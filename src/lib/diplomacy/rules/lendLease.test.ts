import { describe, expect, it } from "vitest";
import { validateLendLeaseAmount } from "./lendLease";

describe("lendLease rules", () => {
  it("enforces GDP cap and available spendable cash", () => {
    expect(
      validateLendLeaseAmount({
        amountLocal: 10_000_000,
        donorGdp: 1_000_000_000,
        donorSpendableCash: 50_000_000,
      }).ok
    ).toBe(true);

    expect(
      validateLendLeaseAmount({
        amountLocal: 30_000_000,
        donorGdp: 1_000_000_000,
        donorSpendableCash: 50_000_000,
      }).ok
    ).toBe(false);

    expect(
      validateLendLeaseAmount({
        amountLocal: 15_000_000,
        donorGdp: 1_000_000_000,
        donorSpendableCash: 5_000_000,
      }).ok
    ).toBe(false);
  });
});
