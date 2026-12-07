/** @vitest-environment happy-dom */
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { ChancellorFundingPanel } from "./ChancellorFundingPanel";

function renderPanel(fundingPoolAmount: number) {
  return render(
    <ChancellorFundingPanel
      regionData={[{ regionId: "LON", regionName: "London", population: 100 }]}
      regionalBudgets={[
        {
          regionId: "LON",
          fundingPoolAmount,
          westminsterGrant: 0,
          nationalGrant: 0,
          federalEqualizationGrant: 0,
          totalBudget: 0,
          propertyValuePerCapita: 0,
          commercialValuePerCapita: 0,
          chancellorAllocationPercent: null,
        },
      ]}
      currentAllocations={{ LON: 100 }}
      canAct
      positionId="chancellor"
      countryCode="uk"
      onUpdate={() => {}}
    />
  );
}

it("formats full native amounts and normalizes overallocations that round to zero", () => {
  renderPanel(1_000);
  expect(screen.getByText("Projected grant £1,000")).toBeTruthy();

  const input = screen.getByRole("spinbutton");
  fireEvent.change(input, { target: { value: "1500" } });
  expect(screen.getByText("-£500")).toBeTruthy();

  for (const value of ["1000", "1000.001", "1000.1"]) {
    fireEvent.change(input, { target: { value } });
    expect(screen.getByText("£0")).toBeTruthy();
    expect(screen.queryByText("-£0")).toBeNull();
  }
});

it.each([NaN, Infinity, -Infinity])("uses a placeholder for non-finite funding %s", (value) => {
  const { container } = renderPanel(value);
  expect(screen.getAllByText(/£\u2014/).length).toBeGreaterThan(0);
  expect(container.textContent).not.toMatch(/NaN|Infinity|∞/);
});
