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
  it("shows needed vs available capacity, congestion pill, and one-hop TEU footprint", () => {
    render(
      <StateFreightCard
        stateName="California"
        freightState={{ observedLoad: 134_037, capacity: 89_359, turn: 529 }}
        plants={basePlants}
        marketSupplies={[
          {
            commodity: "coal",
            label: "Coal",
            icon: "CO",
            colors: "",
            unit: "units",
            units: 1_500,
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
    expect(screen.getByText("134,037")).toBeTruthy();
    expect(screen.getByText("89,359")).toBeTruthy();
    expect(screen.getByText(/Congested/)).toBeTruthy();
    expect(screen.getByText(/~80 TEU\/day \(1-hop\)/)).toBeTruthy();
  });

  it("shows wire/pipe label for zero-freight service sectors", () => {
    render(
      <StateFreightCard
        stateName="California"
        freightState={{ observedLoad: 40_000, capacity: 80_000, turn: 530 }}
        plants={basePlants}
        marketSupplies={[
          {
            commodity: "consulting_services",
            label: "Consulting Services",
            icon: "CS",
            colors: "",
            unit: "eng",
            units: 1_500,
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
