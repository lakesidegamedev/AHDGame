// @vitest-environment happy-dom

import type { ReactElement } from "react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../../../messages/en/corporations.json";
import { describe, expect, it } from "vitest";
import { fireEvent, render as renderView, screen } from "@testing-library/react";
import { pricingAsks } from "@/lib/corporations/rules/sectorCommodityPricing";
import { fundedReceiptUnitCostByCommodity } from "@/lib/market/sellerPricing/rules";
import PricingPanel from "./PricingPanel";
import type { PricingData } from "../types";

function render(ui: ReactElement) {
  return renderView(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      {ui}
    </NextIntlClientProvider>
  );
}

const panel = (pricing: PricingData) =>
  render(<PricingPanel corporationId="c1" sectorId="s1" isCeo pricing={pricing} />);

/** Opens the tooltip on the row label and returns everything on the page. */
function openRow(label: RegExp): string {
  fireEvent.mouseEnter(screen.getByText(label));
  return document.body.textContent ?? "";
}

describe("PricingPanel sales figures", () => {
  it("describes a funded plant's sale against its asking price with no legacy posture", () => {
    const { container } = panel({
      posture: null,
      salesBasis: "settlement",
      effectivePosture: null,
      soldFraction: 0.8,
      clearingFactor: 0.8,
    });
    expect(container.textContent).toContain("Paid against asking price (last turn)");
    const text = openRow(/Paid against asking price/);
    expect(text).toContain("80% of what it offered sold");
    expect(text).toContain("would have earned at its asking price");
    expect(text).not.toContain("Effective posture used");
    expect(text).not.toContain("faded in over 5 game years");
    expect(text).not.toContain("market estimate");
    expect(text).not.toMatch(/[–—]/);
  });

  it("labels the legacy figures as the market estimate where there is no funded record", () => {
    const { container } = panel({
      posture: null,
      salesBasis: "estimate",
      effectivePosture: -0.1,
      soldFraction: 0.55,
      clearingFactor: 0.9,
    });
    expect(container.textContent).toContain("Clearing result (last turn, market estimate)");
    const text = openRow(/Clearing result/);
    expect(text).toContain("Price used: 10% below market");
    expect(screen.getByText(/55% sold of units offered/)).toBeTruthy();
  });

  it("says when a funded plant offered nothing for outside sale", () => {
    const { container } = panel({
      posture: null,
      salesBasis: "settlement",
      effectivePosture: null,
      soldFraction: null,
      clearingFactor: null,
    });
    expect(container.textContent).toContain("Nothing was offered for outside sale last turn.");
  });
});

describe("PricingPanel asking prices", () => {
  it("shows each output's ask beside what buyers paid", () => {
    panel({
      posture: null,
      effectivePosture: null,
      salesBasis: "settlement",
      soldFraction: 0,
      clearingFactor: 0,
      asks: [
        {
          commodity: "electronics",
          askingUnitPrice: 494,
          paidUnitPrice: 480,
          marketUnitPrice: 395,
        },
        {
          commodity: "software",
          askingUnitPrice: 2070,
          paidUnitPrice: null,
          marketUnitPrice: null,
        },
      ],
    });
    const list = screen.getByRole("list", { name: "Asking prices last turn" });
    expect(list.textContent).toContain("Electronics");
    expect(list.textContent).toMatch(/asked.*494.*paid.*480.*market price.*395/);
    expect(list.textContent).toMatch(/asked.*2,?070/);
  });

  it("says when a lowest price held the ask up, and when it waits for a first cost", () => {
    panel({
      posture: null,
      effectivePosture: null,
      salesBasis: "settlement",
      soldFraction: 1,
      clearingFactor: 1,
      asks: [
        {
          commodity: "steel",
          askingUnitPrice: 880,
          paidUnitPrice: 880,
          marketUnitPrice: 600,
          priceFloor: { markup: 0.1, unitCost: 800, held: true },
        },
        {
          commodity: "plastics",
          askingUnitPrice: 950,
          paidUnitPrice: null,
          marketUnitPrice: 950,
          priceFloor: { markup: 0.1 },
        },
      ],
    });
    const text = screen.getByRole("list", { name: "Asking prices last turn" }).textContent;
    expect(text).toContain("Held at your lowest price");
    expect(text).toContain("to make plus 10%");
    expect(text).toContain("starts after the first run");
  });

  it("reads the unit cost from the latest funded run, including the missing-input premium", () => {
    const receipt = {
      inputsConsumed: 600,
      minorInputPremium: 200,
      labourPaid: 200,
      products: [
        {
          commodity: "freight",
          book: "country:ES",
          producedUnits: 10,
          offeredUnits: 10,
          soldUnits: 10,
          revenue: 880,
          askingUnitPrice: 88,
        },
      ],
    };
    const lanePrices = { "freight|country:ES": 200 };
    panel({
      posture: 0.1,
      salesBasis: "settlement",
      effectivePosture: null,
      soldFraction: 1,
      clearingFactor: 1,
      asks: pricingAsks(receipt.products, lanePrices, {
        unitCostByCommodity: fundedReceiptUnitCostByCommodity(receipt, lanePrices),
      }),
    });
    const projection = screen.getByRole("table", { name: "Projected pricing by output" });
    expect(projection.textContent).toMatch(/Cost [^\d]*100\b/);
  });

  it("projects fewer sales when the target goes up, and folds sales rules", () => {
    render(
      <PricingPanel
        corporationId="c1"
        sectorId="s1"
        isCeo
        sellOutsideFirst={false}
        inventory={{
          stockpileUnsold: false,
          hasStorableOutput: false,
          heldUnits: 0,
          heldValueAnchor: 0,
          byCommodity: [],
          drainedUnits: 0,
          spoiledUnits: 0,
        }}
        sectorLabel="Logistics"
        pricing={{
          posture: null,
          effectivePosture: null,
          salesBasis: "settlement",
          soldFraction: 1,
          clearingFactor: 1,
          asks: [
            {
              commodity: "freight",
              askingUnitPrice: 1000,
              paidUnitPrice: 1000,
              marketUnitPrice: 1000,
              offeredUnits: 1000,
              soldUnits: 1000,
              unitCost: 400,
              bookDemandRatio: 1.0,
            },
          ],
        }}
      />
    );

    const summary = screen.getByTestId("pricing-projection-summary");
    expect(summary.textContent).toContain("Est. outside sales");
    expect(summary.textContent).toContain("Est. outside profit");
    expect(screen.queryByText("A higher price loses sales:")).toBeNull();
    fireEvent.click(screen.getByText("Custom"));
    const target = screen.getByRole("slider", { name: "Target" });
    fireEvent.change(target, { target: { value: target.getAttribute("min") } });
    expect(screen.getByText("A higher price loses sales:")).toBeTruthy();
    expect(screen.getByText(/Sales & supply rules/)).toBeTruthy();
    expect(
      screen.getByText(/Stockpiling not applicable: Logistics produces services/)
    ).toBeTruthy();
    expect(screen.queryByText("Run full & stockpile unsold goods")).toBeNull();
  });

  it("keeps full-run stockpiling OFF for legacy stockpileUnsold sectors until explicitly opted in", () => {
    render(
      <PricingPanel
        corporationId="c1"
        sectorId="s1"
        isCeo
        sellOutsideFirst={false}
        inventory={{
          stockpileUnsold: true,
          runFullToStockpile: false,
          hasStorableOutput: true,
          heldUnits: 1420,
          heldValueAnchor: 184000,
          byCommodity: [{ commodity: "steel", units: 1420 }],
          drainedUnits: 0,
          spoiledUnits: 0,
        }}
        sectorLabel="Manufacturing"
        pricing={{
          posture: null,
          effectivePosture: null,
          salesBasis: "settlement",
          soldFraction: 1,
          clearingFactor: 1,
        }}
      />
    );

    expect(screen.getByText("Run full & stockpile unsold goods")).toBeTruthy();
    expect(screen.getByText(/1,420 units/)).toBeTruthy();
    const switches = screen.getAllByRole("switch") as HTMLInputElement[];
    expect(switches[switches.length - 1]!.checked).toBe(false);
  });

  it("shows the full-run stockpiling switch ON when runFullToStockpile is opted in", () => {
    render(
      <PricingPanel
        corporationId="c1"
        sectorId="s1"
        isCeo
        sellOutsideFirst={false}
        inventory={{
          stockpileUnsold: true,
          runFullToStockpile: true,
          hasStorableOutput: true,
          heldUnits: 500,
          heldValueAnchor: 65000,
          byCommodity: [{ commodity: "steel", units: 500 }],
          drainedUnits: 0,
          spoiledUnits: 0,
        }}
        sectorLabel="Manufacturing"
        pricing={{
          posture: null,
          effectivePosture: null,
          salesBasis: "settlement",
          soldFraction: 1,
          clearingFactor: 1,
        }}
      />
    );

    const switches = screen.getAllByRole("switch") as HTMLInputElement[];
    expect(switches[switches.length - 1]!.checked).toBe(true);
  });
});

describe("PricingPanel price above target", () => {
  it("says when last turn asked more than the target", () => {
    const { container } = panel({
      posture: null,
      effectivePosture: null,
      salesBasis: "settlement",
      soldFraction: 0.06,
      clearingFactor: 0.06,
      asks: [
        {
          commodity: "network_services",
          askingUnitPrice: 27687,
          paidUnitPrice: 24788,
          marketUnitPrice: 24788,
          offeredUnits: 1000,
          soldUnits: 58,
          unitCost: 12000,
          bookDemandRatio: 0.8,
        },
      ],
    });
    const banner = screen.getByTestId("pricing-asked-over-target");
    expect(banner.textContent).toContain("above your target");
    expect(banner.textContent).toMatch(/27,?687/);
    expect(banner.textContent).toMatch(/24,?788/);
    expect(container.textContent).toMatch(/27,?687\s*\+?11\.7% vs mkt/);

    const mobileCards = screen.getByTestId("pricing-projection-cards");
    expect(mobileCards.textContent).toContain("Network Services");
    expect(mobileCards.textContent).toMatch(/27,?687/);
  });
});
