/**
 * @vitest-environment happy-dom
 */
import type { ReactElement } from "react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../../../messages/en/corporations.json";
import { describe, expect, it } from "vitest";
import { render as renderView, screen } from "@testing-library/react";
import StateFreightCard from "./StateFreightCard";
import type { PlantsData } from "../types";

function render(ui: ReactElement) {
  return renderView(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      {ui}
    </NextIntlClientProvider>
  );
}

const basePlants = {
  capacityUnits: 2_000,
  producedUnits: 1_500,
} as unknown as PlantsData;

describe("StateFreightCard", () => {
  it("shows a real shortage that would disappear in whole units", () => {
    render(
      <StateFreightCard
        stateName="Missouri"
        freightState={{
          mode: "funded",
          turn: 1,
          stateSupply: 100.1,
          stateDemand: 100.4,
          countryId: "US",
          countrySupply: 200,
          countryDemand: 200,
        }}
        plants={basePlants}
        marketSupplies={[]}
      />
    );
    expect(screen.getByText("100.1")).toBeTruthy();
    expect(screen.getByText("100.4")).toBeTruthy();
    expect(screen.getByText("-0.3 TEU/turn")).toBeTruthy();
  });

  it("shows reconciled per-turn state and national balances on funded worlds without legacy blocking copy", () => {
    render(
      <StateFreightCard
        stateName="California"
        freightState={{
          mode: "funded",
          turn: 534,
          stateSupply: 4_507.95,
          stateDemand: 1_382.69,
          countryId: "US",
          countrySupply: 47_655.88,
          countryDemand: 49_890.46,
        }}
        plants={basePlants}
        marketSupplies={[
          {
            commodity: "coal",
            label: "Coal",
            icon: "CO",
            colors: "",
            unit: "units",
            units: 36_000,
            rate: 1,
            basePrice: 1,
            globalPrice: 1,
            nationalPrice: 1,
            regionalPrice: 1,
            marketPrice: 1,
            weight: 100,
            priceImpact: 0,
          },
        ]}
      />
    );

    expect(screen.getByText("State freight")).toBeTruthy();
    expect(screen.getByText("Surplus locally")).toBeTruthy();
    expect(screen.getByText("California (T534)")).toBeTruthy();
    // Displayed rows reconcile: 4,508 - 1,383 = +3,125 TEU/turn.
    expect(screen.getByText("4,508")).toBeTruthy();
    expect(screen.getByText("1,383")).toBeTruthy();
    expect(screen.getByText("+3,125 TEU/turn")).toBeTruthy();
    expect(screen.getByText("National book (US)")).toBeTruthy();
    expect(screen.getByText("-2,234 TEU/turn")).toBeTruthy();
    expect(screen.getByText(/47,656 supply \/ 49,890 demand TEU\/turn/)).toBeTruthy();
    expect(screen.getByText(/can be offered to the US national book/)).toBeTruthy();
    expect(screen.queryByText(/Blocked/)).toBeNull();
    expect(screen.queryByText(/1-hop/)).toBeNull();
  });

  it("shows local shortage state on funded worlds when state demand exceeds state supply", () => {
    render(
      <StateFreightCard
        stateName="Texas"
        freightState={{
          mode: "funded",
          turn: 534,
          stateSupply: 2_600,
          stateDemand: 27_900,
          countryId: "US",
          countrySupply: 48_600,
          countryDemand: 45_300,
        }}
        plants={basePlants}
        marketSupplies={[]}
      />
    );

    expect(screen.getByText("State short")).toBeTruthy();
    expect(screen.getByText("-25,300 TEU/turn")).toBeTruthy();
    expect(screen.getByText(/exceeds local supply/)).toBeTruthy();
  });

  it("shows per-turn needed vs available capacity, congestion pill, and one-hop TEU/turn footprint on legacy sourcing worlds", () => {
    render(
      <StateFreightCard
        stateName="California"
        freightState={{ mode: "sourcing", observedLoad: 5_585, capacity: 3_723, turn: 529 }}
        plants={basePlants}
        marketSupplies={[
          {
            commodity: "coal",
            label: "Coal",
            icon: "CO",
            colors: "",
            unit: "units",
            // 36,000 daily coal units -> 1,500 per turn -> 80 TEU/turn at 2,000/1,500 capacity.
            units: 36_000,
            rate: 1,
            basePrice: 1,
            globalPrice: 1,
            nationalPrice: 1,
            regionalPrice: 1,
            marketPrice: 1,
            weight: 100,
            priceImpact: 0,
          },
        ]}
      />
    );

    expect(screen.getByText("State freight")).toBeTruthy();
    expect(screen.getByText("150%")).toBeTruthy();
    expect(screen.getByText("5,585")).toBeTruthy();
    expect(screen.getByText("3,723")).toBeTruthy();
    expect(screen.getAllByText("TEU/turn")).toHaveLength(2);
    expect(screen.getByText(/Blocked 150%/)).toBeTruthy();
    expect(screen.getByText(/~80 TEU\/turn \(1-hop\)/)).toBeTruthy();
  });

  it("shows wire/pipe label for zero-freight service sectors on legacy sourcing worlds", () => {
    render(
      <StateFreightCard
        stateName="California"
        freightState={{ mode: "sourcing", observedLoad: 1_667, capacity: 3_333, turn: 530 }}
        plants={basePlants}
        marketSupplies={[
          {
            commodity: "consulting_services",
            label: "Consulting Services",
            icon: "CS",
            colors: "",
            unit: "eng",
            units: 36_000,
            rate: 1,
            basePrice: 1,
            globalPrice: 1,
            nationalPrice: 1,
            regionalPrice: 1,
            marketPrice: 1,
            weight: 100,
            priceImpact: 0,
          },
        ]}
      />
    );

    expect(screen.getByText("Normal")).toBeTruthy();
    expect(screen.getByText("0 TEU (wire / pipe)")).toBeTruthy();
  });
});
