import { expect, it } from "vitest";
import { fmtMoney } from "./formatters";

it.each([
  [1_000_000, "$1.0M"],
  [12_345, "$12K"],
  [-1_500_000, "$-1500000"],
  [-500, "$-500"],
  [0, "$0"],
  [-0.001, "$0"],
  [NaN, "$\u2014"],
  [Infinity, "$\u2014"],
  [-Infinity, "$\u2014"],
])("formats HQ treasury %s", (value, expected) => {
  expect(fmtMoney(value)).toBe(expected);
});
