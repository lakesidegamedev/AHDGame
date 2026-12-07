/** @vitest-environment happy-dom */
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { BudgetSummaryPanel } from "./BudgetSummaryPanel";

it.each([
  [-1_250_000_000, "-£1.25B"],
  [1_000_000, "+£1.0M"],
  [-1_250, "-£1K"],
  [-500, "-£500"],
  [0, "£0"],
  [-0.001, "£0"],
  [NaN, "£\u2014"],
  [Infinity, "£\u2014"],
  [-Infinity, "£\u2014"],
])("formats budget figure %s using the supplied symbol", (value, expected) => {
  render(
    <BudgetSummaryPanel
      title="Regional budget"
      stats={[{ label: "Balance", value, colorClass: "text-success" }]}
      balance={value}
      currencySymbol="£"
    />
  );
  expect(screen.getByText(expected)).toBeTruthy();
});
