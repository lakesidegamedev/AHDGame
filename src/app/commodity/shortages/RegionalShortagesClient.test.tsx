/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { CommodityData } from "@/app/country/[code]/stockmarket/types";
import RegionalShortagesClient, { computeRegionalShortages } from "./RegionalShortagesClient";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({ formatPrice: (v: number) => `$${v.toFixed(2)}` }),
}));

vi.mock("@/contexts/RegisteredCountriesContext", () => ({
  useCountryDisplayName: () => (id: string) => (id === "US" ? "United States" : "United Kingdom"),
  useActivePreset: () => "modern",
}));

const defaultCommodityFields = {
  icon: "",
  colors: "",
  globalSupply: 0,
  globalDemand: 0,
  exchangeSupply: 0,
  exchangeDemand: 0,
  priceChange: 0,
  turn: 1,
};

const sampleCommodities: CommodityData[] = [
  {
    ...defaultCommodityFields,
    commodity: "steel",
    label: "Steel",
    unit: "t",
    globalPrice: 120,
    basePrice: 100,
    nationalSupply: { US: 50, UK: 100 },
    nationalDemand: { US: 200, UK: 80 },
    nationalPrices: { US: 135, UK: 95 },
    stateSupply: { CA: 10, TX: 40 },
    stateDemand: { CA: 90, TX: 20 },
    statePrices: { CA: 150, TX: 90 },
  },
  {
    ...defaultCommodityFields,
    commodity: "coal",
    label: "Coal",
    unit: "t",
    globalPrice: 50,
    basePrice: 50,
    nationalSupply: { US: 300, UK: 20 },
    nationalDemand: { US: 100, UK: 60 },
    nationalPrices: { US: 45, UK: 75 },
    stateSupply: { CA: 0, TX: 300 },
    stateDemand: { CA: 30, TX: 50 },
    statePrices: { CA: 70, TX: 45 },
  },
];

describe("RegionalShortagesClient", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        commodities: sampleCommodities,
        scopeMeta: {
          countryIds: ["US", "UK"],
          statesByCountry: { US: ["CA", "TX"], UK: [] },
        },
      }),
    } as never);
  });

  it("computeRegionalShortages filters to demand > supply and sorts by largest gap", () => {
    const usAll = computeRegionalShortages(sampleCommodities, "US", "all");
    expect(usAll.map((r) => r.commodity)).toEqual(["steel"]);
    expect(usAll[0].gap).toBe(150);

    const ca = computeRegionalShortages(sampleCommodities, "US", "CA");
    expect(ca.map((r) => r.commodity)).toEqual(["steel", "coal"]);
    expect(ca[0].gap).toBe(80);
    expect(ca[1].gap).toBe(30);
  });

  it("uses regional totals for a legacy save and zero for an empty funded country book", () => {
    const steel = { ...sampleCommodities[0], nationalSupply: {}, nationalDemand: {} };
    const stateCountryMap = new Map([
      ["CA", "US"],
      ["TX", "US"],
    ]);
    expect(computeRegionalShortages([steel], "US", "all", true, stateCountryMap)[0]).toMatchObject({
      supply: 50,
      demand: 110,
    });
    expect(
      computeRegionalShortages(
        [{ ...steel, nationalBalanceSource: "funded_book" }],
        "US",
        "all",
        true,
        stateCountryMap
      )[0]
    ).toMatchObject({ supply: 0, demand: 0 });
  });

  it("opens the selected country's all-commodities view and includes surpluses", async () => {
    render(<RegionalShortagesClient initialCountry="UK" initialShowAll />);
    expect(await screen.findByText("Steel")).toBeTruthy();
    expect(screen.getByText("Coal")).toBeTruthy();
    expect(screen.getByText("80 t")).toBeTruthy();
    expect(screen.getByText("+20 t")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: (text) => text.startsWith("Shortages only") }));
    expect(screen.queryByText("Steel")).toBeNull();
    expect(screen.getByText("Coal")).toBeTruthy();
  });

  it("renders national shortages and updates when switching country or state", async () => {
    render(<RegionalShortagesClient />);
    expect(await screen.findByText("Steel")).toBeTruthy();
    expect(screen.queryByText("Coal")).toBeNull();

    fireEvent.change(screen.getByLabelText("State or region"), { target: { value: "CA" } });
    await waitFor(() => expect(screen.getByText("Coal")).toBeTruthy());

    fireEvent.change(screen.getByLabelText("Country"), { target: { value: "UK" } });
    await waitFor(() => {
      expect(screen.getByText("Coal")).toBeTruthy();
      expect(screen.queryByText("Steel")).toBeNull();
    });
  });
});
