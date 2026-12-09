// @vitest-environment happy-dom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import PriceBreakdownPanel from "./PriceBreakdownPanel";

afterEach(cleanup);

const breakdown = {
  nominalBase: 254.82,
  scarcityMult: 2.03,
  scarcityChange: 0.028,
  direction: "rising" as const,
  costPassThrough: 1.39,
  priceMultiple: 3.2,
  pressure: "demand-over-supply" as const,
  maxMovePerTurn: 0.06,
  pricingLeavesOutBackground: false,
};

const flows = {
  basis: "ledger_aggregate" as const,
  clearingBasis: "global_pooled_availability" as const,
  turn: 488,
  clearedUnits: 159706,
  clearedUnitsPooled: 159706,
  unmetDemandUnits: 36716,
  unmetDemandUnitsPooled: 36716,
  surplusUnits: 0,
  surplusUnitsPooled: 0,
  stockUnits: 48200,
  coverTurns: 4,
};

describe("PriceBreakdownPanel", () => {
  it("renders a compact 4-cell strip with price drivers and global stock without prose walls", () => {
    render(
      <PriceBreakdownPanel
        breakdown={breakdown}
        formatPrice={(n) => `$${n.toFixed(2)}`}
        flows={flows}
        unit="tons"
      />
    );
    expect(screen.getByText("Adjusted base")).toBeTruthy();
    expect(screen.getByText("$254.82")).toBeTruthy();
    expect(screen.getByText("2.03x")).toBeTruthy();
    expect(screen.getByText("+2.8%")).toBeTruthy();
    expect(screen.getByText("1.39x")).toBeTruthy();
    expect(screen.getByText("Global stock")).toBeTruthy();
    expect(screen.getByText("48.2K tons")).toBeTruthy();
    expect(screen.getByText("4t cover")).toBeTruthy();
    expect(screen.queryByText(/The premium builds up/)).toBeNull();
  });

  it("renders global stock even without scarcity breakdown", () => {
    render(
      <PriceBreakdownPanel
        breakdown={null}
        formatPrice={(n) => `$${n.toFixed(2)}`}
        flows={flows}
        unit="tons"
      />
    );
    expect(screen.getByText("Global stock")).toBeTruthy();
    expect(screen.queryByText("Adjusted base")).toBeNull();
  });

  it("renders nothing when both breakdown and global stock are absent", () => {
    const { container } = render(
      <PriceBreakdownPanel breakdown={null} formatPrice={(n) => `$${n}`} />
    );
    expect(container.textContent).toBe("");
  });
});
