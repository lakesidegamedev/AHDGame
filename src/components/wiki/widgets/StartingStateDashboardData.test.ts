import { expect, it } from "vitest";
import { formatCompactCurrency, formatMoney } from "./StartingStateDashboardData";

it.each([
  [1_200_000, "$1.2M"],
  [-1_250, "-$1.3K"],
  [0, "$0"],
  [-0.001, "$0"],
  [NaN, "$\u2014"],
  [Infinity, "$\u2014"],
  [-Infinity, "$\u2014"],
])("formats opening treasury %s", (value, expected) => {
  expect(formatMoney(value)).toBe(expected);
});

it.each([
  [-1_200, "GBP", "-£1K"],
  [1_200, "CAD", "$1K"],
  [1_200_000_000_000, "EUR", "€1.2T"],
  [0, "GBP", "£0"],
  [-0.001, "GBP", "£0"],
  [NaN, "GBP", "£\u2014"],
  [Infinity, "GBP", "£\u2014"],
  [-Infinity, "GBP", "£\u2014"],
] as const)("formats opening economy amount %s with the narrow %s symbol", (value, code, text) => {
  expect(formatCompactCurrency(value, code)).toBe(text);
});
