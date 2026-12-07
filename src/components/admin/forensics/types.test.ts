import { expect, it } from "vitest";
import { currencySymbol, formatAmount } from "./types";

it.each([
  [-1_234.567, "GBP", true, "-£1,234.567"],
  [12.5, "USD", false, "$12.5"],
  [12.5, "XTS", true, "+XTS12.5"],
  [12, undefined, true, "+₳12"],
  [0, "JPY", true, "¥0"],
  [-0.001, "GBP", true, "-£0.001"],
  [-0.0001, "GBP", true, "£0"],
  [NaN, "GBP", true, "\u2014"],
  [Infinity, "USD", false, "$\u2014"],
  [-Infinity, "XTS", false, "XTS\u2014"],
] as const)("formats audit amount %s in %s with explicitSign=%s", (value, code, sign, text) => {
  expect(formatAmount(value, code, sign)).toBe(text);
});

it("resolves known, anchor, and unknown currency labels", () => {
  expect(currencySymbol("GBP")).toBe("£");
  expect(currencySymbol()).toBe("₳");
  expect(currencySymbol("XTS")).toBe("XTS");
});
