import { expect, it } from "vitest";
import { formatAmount, formatLimitRate } from "./formatters";

it("preserves the rate that determines whether a limit order fills", () => {
  expect(formatLimitRate(0.12343)).toBe("0.12343");
  expect(formatLimitRate(0.12344)).toBe("0.12344");
});

it.each([
  [1_234_560, "1.23M"],
  [12_345, "12.3K"],
  [999.995, "1,000"],
  [12.5, "12.5"],
  [-1_234.567, "-1,234.57"],
  [0, "0"],
  [-0.001, "0"],
  [NaN, "\u2014"],
  [Infinity, "\u2014"],
  [-Infinity, "\u2014"],
])("formats forex face units %s without a currency prefix", (value, expected) => {
  expect(formatAmount(value)).toBe(expected);
});
