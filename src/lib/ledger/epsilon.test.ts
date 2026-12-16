import { expect, it } from "vitest";
import { isAnchorBalanced, nativeImbalance } from "./epsilon";

it("keeps the strict threshold and original order of additions for a single currency", () => {
  const legs = [1e16, 1, -1e16, 1e7].map((amount) => ({
    amount,
    anchorAmount: amount,
    currencyCode: "USD" as const,
  }));
  expect(isAnchorBalanced(legs)).toBe(false);
  expect(nativeImbalance(legs)).toEqual({ currencyCode: "USD", residual: 1e7 });
  expect(isAnchorBalanced(legs.slice(0, 3))).toBe(true);
  expect(nativeImbalance(legs.slice(0, 3))).toBeNull();
  expect(nativeImbalance([{ amount: 0.01, currencyCode: "USD" }])).toEqual({
    currencyCode: "USD",
    residual: 0.01,
  });
});
it("checks anchor amounts on mixed currencies and skips the native residual", () => {
  const legs = [
    { currencyCode: "USD" as const, amount: 12, anchorAmount: 12 },
    { currencyCode: "EUR" as const, amount: -3, anchorAmount: -7 },
  ];
  expect(isAnchorBalanced(legs)).toBe(false);
  expect(nativeImbalance(legs)).toBeNull();
  expect(nativeImbalance([])).toBeNull();
  expect(isAnchorBalanced([])).toBe(true);
});
