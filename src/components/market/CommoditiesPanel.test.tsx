/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CommodityData } from "@/app/country/[code]/stockmarket/types";
import { CommoditiesPanel } from "./CommoditiesPanel";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({ formatPrice: (n: number) => `$${n}`, inputSymbol: "$" }),
}));

afterEach(cleanup);

function row(over: Partial<CommodityData> & Pick<CommodityData, "commodity" | "label">) {
  return {
    icon: "",
    colors: "",
    unit: "u",
    basePrice: 100,
    globalPrice: 100,
    globalSupply: 100,
    globalDemand: 600,
    priceChange: 0,
    ...over,
  } as CommodityData;
}

function renderPanel(commodities: CommodityData[], supplyEnabled = false) {
  return render(
    <CommoditiesPanel
      commodities={commodities}
      loading={false}
      error=""
      supplyEnabled={supplyEnabled}
    />
  );
}

describe("CommoditiesPanel balance", () => {
  it("names the short states for a good sold only inside each state", () => {
    renderPanel([
      row({
        commodity: "healthcare_services",
        label: "Healthcare Services",
        stateShortage: { shortStates: 12, tradingStates: 218 },
      }),
    ]);
    const pill = screen.getByText("Short in 12 of 218 states");
    expect(pill.getAttribute("title")).toContain("Sold only inside each state");
    expect(screen.queryByText("Short")).toBeNull();
  });

  it("says every state is supplied even when the world total reads short", () => {
    renderPanel([
      row({
        commodity: "construction_services",
        label: "Construction",
        stateShortage: { shortStates: 0, tradingStates: 40 },
      }),
    ]);
    expect(screen.getByText("Supplied in every state")).toBeTruthy();
  });

  it("keeps the world balance for goods that trade between states", () => {
    renderPanel([row({ commodity: "food", label: "Food Products" })]);
    expect(screen.getByText("Short")).toBeTruthy();
  });

  it("calls old stock an overhang, not a surplus, when new output matches orders", () => {
    renderPanel([
      row({
        commodity: "building_materials",
        label: "Building Materials",
        globalSupply: 150,
        globalDemand: 100,
        carriedStock: 52,
      }),
    ]);
    const pill = screen.getByText("Old stock left");
    expect(pill.getAttribute("title")).toContain("unsold stock from earlier turns");
    expect(screen.queryByText("Surplus")).toBeNull();
  });

  it("still calls a surplus when new output alone exceeds orders and reconciles breakdown tooltip", () => {
    renderPanel([
      row({
        commodity: "electronics",
        label: "Electronics",
        globalSupply: 150,
        globalDemand: 100,
        carriedStock: 10,
        backgroundEconomy: { sold: 5, bought: 4 },
        nationalBalanceSource: "funded_book",
      }),
    ]);
    expect(screen.getByText("Surplus")).toBeTruthy();
    // Breakdown stays off the table row and reconciles inside the interactive tooltip.
    expect(screen.queryByText(/incl\. 10 old stock/)).toBeNull();
    fireEvent.click(screen.getByText("150 / 100"));
    expect(screen.getByText("New producer output")).toBeTruthy();
    expect(screen.getByText("135")).toBeTruthy();
    expect(screen.getByText("Old stock carried")).toBeTruthy();
    expect(screen.getByText("10")).toBeTruthy();
    expect(screen.getByText("Background economy supply")).toBeTruthy();
    expect(screen.getByText("World offers")).toBeTruthy();
    expect(screen.getByText("World first-choice orders")).toBeTruthy();
    expect(screen.getByText("u per turn")).toBeTruthy();
    expect(screen.getByText("5")).toBeTruthy();
    expect(screen.getByText("Active buyers")).toBeTruthy();
    expect(screen.getByText("96")).toBeTruthy();
  });

  it("does not label a carried-stock glut as Short when new output is below orders", () => {
    renderPanel([
      row({
        commodity: "steel",
        label: "Steel",
        globalSupply: 200,
        globalDemand: 100,
        carriedStock: 160,
      }),
    ]);
    const pill = screen.getByText("Old stock left");
    expect(pill.getAttribute("title")).toContain(
      "New output is below orders, but unsold stock still exceeds demand."
    );
    expect(pill.getAttribute("title")).toContain("40");
    expect(pill.getAttribute("title")).toContain("unsold stock from earlier turns");
    expect(screen.queryByText("Short")).toBeNull();
  });

  it("labels total supply matching demand as Balanced even when carried stock fills the gap", () => {
    renderPanel([
      row({
        commodity: "chemicals",
        label: "Industrial Chemicals",
        globalSupply: 100,
        globalDemand: 100,
        carriedStock: 40,
      }),
    ]);
    const pill = screen.getByText("Balanced");
    expect(pill.getAttribute("title")).toContain("unsold stock from earlier turns");
    expect(pill.getAttribute("title")).toContain("60");
    expect(screen.queryByText("Short")).toBeNull();
  });

  it("still labels Short when total supply including carried stock is below demand", () => {
    renderPanel([
      row({
        commodity: "copper",
        label: "Copper",
        globalSupply: 80,
        globalDemand: 100,
        carriedStock: 20,
      }),
    ]);
    expect(screen.getByText("Short")).toBeTruthy();
  });

  it("uses only red (shortage), green (glut/surplus), and grey (balanced) in Supply/demand bars and Balance pills", () => {
    const { container } = renderPanel([
      row({
        commodity: "iron",
        label: "Iron Ore",
        globalSupply: 60,
        globalDemand: 100,
      }),
      row({
        commodity: "chemicals",
        label: "Industrial Chemicals",
        globalSupply: 160,
        globalDemand: 100,
        carriedStock: 80,
      }),
      row({
        commodity: "energy",
        label: "Electricity",
        globalSupply: 100,
        globalDemand: 100,
      }),
    ]);
    const tbody = container.querySelector("tbody")!;
    expect(tbody.querySelector(".bg-error")).toBeTruthy();
    expect(tbody.querySelector(".bg-success")).toBeTruthy();
    expect(tbody.querySelector(".bg-muted\\/60")).toBeTruthy();
    expect(tbody.querySelector(".bg-primary\\/70")).toBeNull();
    expect(tbody.querySelector(".bg-primary\\/75")).toBeNull();
    expect(tbody.querySelector(".bg-warning\\/80")).toBeNull();
  });
});

it("renders commodity icon and name as the detail link and removes the Detail column link", () => {
  renderPanel(
    [
      row({
        commodity: "steel",
        label: "Steel & Metals",
        icon: "Fe",
        colors: "bg-slate-500/15 text-slate-400 border-slate-500/30",
      }),
    ],
    true
  );

  const link = screen.getByRole("link", { name: /Steel & Metals/ });
  expect(link.getAttribute("href")).toBe("/commodity/steel");
  expect(link.textContent).toContain("Fe");
  expect(screen.queryByRole("link", { name: "Detail" })).toBeNull();
  const offersLink = screen.getByRole("link", { name: "Offers" });
  expect(offersLink.getAttribute("href")).toBe("/commodity/steel/offers");
});

it("shows a rising last-turn price alongside a negative annualized change", () => {
  renderPanel([
    row({
      commodity: "chemicals",
      label: "Industrial Chemicals",
      lastTurnPriceChange: 1.43,
      priceChange: -31.3,
    }),
  ]);

  const columns = screen.getAllByRole("columnheader");
  const cells = screen.getAllByRole("cell");
  expect(
    cells[columns.indexOf(screen.getByRole("columnheader", { name: "Last turn" }))]?.textContent
  ).toBe("+1.4%");
  expect(
    cells[columns.indexOf(screen.getByRole("columnheader", { name: /Yearly rate/ }))]?.textContent
  ).toBe("-31.3%");
});

describe("premiumTitle", () => {
  it("names the stored premium and says it eases when supply exceeds demand", async () => {
    const { premiumTitle } = await import("./CommoditiesPanel");
    const title = premiumTitle({
      globalSupply: 100,
      globalDemand: 87.5,
      priceAttribution: {
        appliedPrice: 3.59,
        realBasePrice: 1,
        nominalInflation: 0.2,
        scarcityMemory: 2.052,
        producerInputCostPassThrough: 0,
        marketBalance: 0,
        adjustmentLag: 0,
        explicitOverride: 0,
      },
    } as never);
    expect(title).toContain("2.71x");
    expect(title).toContain("eases by up to 6% a turn");
  });
});

describe("CommoditiesPanel price cap basis", () => {
  it("shows a compact At cap badge inline and moves the basis explanation into the tooltip", () => {
    renderPanel([
      row({
        commodity: "steel",
        label: "Steel",
        basePrice: 100,
        globalPrice: 360,
        priceCeiling: 360,
        priceCapBasis: { multiplier: 3, nominalIndex: 1.2 },
      }),
    ]);
    const capBadge = screen.getByText("At cap");
    expect(screen.queryByText(/inflation-adjusted base/)).toBeNull();
    fireEvent.click(capBadge);
    expect(
      screen.getByText("3x the inflation-adjusted base (base x 1.20 = +260% vs original base)")
    ).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: /vs original base/ })).toBeTruthy();
  });
});
