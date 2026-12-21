/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MarketSharePanel } from "./MarketSharePanel";

function mockLegacyFetch() {
  return vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      basisChange: {
        turn: 347,
        from: "revenue-proxy-v1",
        to: "plants-ledger-v1",
      },
      series: [
        {
          commodity: "energy",
          label: "Energy",
          icon: "EN",
          unit: "MWh",
          points: [
            {
              turn: 346,
              outputUnits: 9_500_000,
              globalSupplyUnits: 20_000_000,
              sharePercent: 47.5,
              stockUnits: 1_000_000,
            },
            {
              turn: 347,
              outputUnits: 2_150_000,
              globalSupplyUnits: 20_000_000,
              sharePercent: 10.75,
              stockUnits: 1_000_000,
            },
          ],
        },
      ],
    }),
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", mockLegacyFetch());
});

describe("MarketSharePanel output basis", () => {
  it("labels the historical calculation change instead of presenting it as lost production", async () => {
    render(<MarketSharePanel corpId="example-corp" />);

    await waitFor(() =>
      expect(screen.getByText(/Reporting basis changed at turn 347/)).toBeTruthy()
    );
    expect(screen.getByText(/reporting correction, not production disappearing/)).toBeTruthy();
    expect(screen.getByText("Basis changed")).toBeTruthy();
  });

  it("lets players filter by commodity, global vs home country, and corporate vs total supply", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("scope=global")) {
        return {
          ok: true,
          json: async () => ({
            homeCountryId: "US",
            scope: "global",
            availableCountries: [
              { countryId: "US", isHome: true },
              { countryId: "DE", isHome: false },
            ],
            series: [
              {
                commodity: "iron",
                label: "Iron Ore",
                icon: "FE",
                unit: "t",
                points: [
                  {
                    turn: 808,
                    outputUnits: 500,
                    globalSupplyUnits: 500_000,
                    sharePercent: 0.1,
                    corporateSupplyUnits: 25_000,
                    corporateSharePercent: 2,
                    stockUnits: 10_000,
                  },
                  {
                    turn: 809,
                    outputUnits: 600,
                    globalSupplyUnits: 600_000,
                    sharePercent: 0.1,
                    corporateSupplyUnits: 30_000,
                    corporateSharePercent: 2,
                    stockUnits: 10_000,
                  },
                ],
              },
              {
                commodity: "coal",
                label: "Coal",
                icon: "CL",
                unit: "t",
                points: [
                  {
                    turn: 808,
                    outputUnits: 100,
                    globalSupplyUnits: 200_000,
                    sharePercent: 0.05,
                    corporateSupplyUnits: 5_000,
                    corporateSharePercent: 2,
                    stockUnits: 5_000,
                  },
                  {
                    turn: 809,
                    outputUnits: 120,
                    globalSupplyUnits: 300_000,
                    sharePercent: 0.04,
                    corporateSupplyUnits: 6_000,
                    corporateSharePercent: 2,
                    stockUnits: 5_000,
                  },
                ],
              },
            ],
          }),
        };
      }

      if (url.includes("scope=DE")) {
        return {
          ok: true,
          json: async () => ({
            homeCountryId: "US",
            scope: "DE",
            availableCountries: [
              { countryId: "US", isHome: true },
              { countryId: "DE", isHome: false },
            ],
            series: [],
          }),
        };
      }

      return {
        ok: true,
        json: async () => ({
          homeCountryId: "US",
          scope: "US",
          availableCountries: [
            { countryId: "US", isHome: true },
            { countryId: "DE", isHome: false },
          ],
          series: [
            {
              commodity: "iron",
              label: "Iron Ore",
              icon: "FE",
              unit: "t",
              points: [
                {
                  turn: 808,
                  outputUnits: 500,
                  globalSupplyUnits: 25_000,
                  sharePercent: 2,
                  corporateSupplyUnits: 2_000,
                  corporateSharePercent: 25,
                  stockUnits: 10_000,
                },
                {
                  turn: 809,
                  outputUnits: 600,
                  globalSupplyUnits: 30_000,
                  sharePercent: 2,
                  corporateSupplyUnits: 2_000,
                  corporateSharePercent: 30,
                  stockUnits: 10_000,
                },
              ],
            },
            {
              commodity: "coal",
              label: "Coal",
              icon: "CL",
              unit: "t",
              points: [
                {
                  turn: 808,
                  outputUnits: 100,
                  globalSupplyUnits: 5_000,
                  sharePercent: 2,
                  corporateSupplyUnits: 1_000,
                  corporateSharePercent: 10,
                  stockUnits: 5_000,
                },
                {
                  turn: 809,
                  outputUnits: 120,
                  globalSupplyUnits: 5_000,
                  sharePercent: 2.4,
                  corporateSupplyUnits: 1_000,
                  corporateSharePercent: 12,
                  stockUnits: 5_000,
                },
              ],
            },
          ],
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<MarketSharePanel corpId="example-corp" />);

    await waitFor(() => expect(screen.getByLabelText("Market scope")).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/corporations/example-corp/commodity-history?scope=auto"
    );

    // Defaults to home country + corporate producers share instead of tiny global total share.
    expect(within(screen.getByRole("table")).getByText("30.0%")).toBeTruthy();
    expect(screen.getByText("United States corporate supply per turn")).toBeTruthy();

    // Switch commodity via top selector.
    fireEvent.change(screen.getByLabelText("Commodity"), { target: { value: "coal" } });
    expect(screen.getByLabelText("Coal Share % by turn")).toBeTruthy();

    // Switch supply basis to Total supply (incl. background economy).
    fireEvent.click(screen.getByRole("radio", { name: "Total supply" }));
    expect(screen.getByText("United States supply per turn")).toBeTruthy();
    expect(within(screen.getByRole("table")).getByText("2.4%")).toBeTruthy();

    // Switch geographic scope to Global.
    fireEvent.change(screen.getByLabelText("Market scope"), { target: { value: "global" } });
    await waitFor(() => expect(screen.getByText("Global supply per turn")).toBeTruthy());
    expect(within(screen.getByRole("table")).getByText("0.04%")).toBeTruthy();

    // Switching to an empty operating country keeps the Market scope control visible.
    fireEvent.change(screen.getByLabelText("Market scope"), { target: { value: "DE" } });
    await waitFor(() =>
      expect(
        screen.getByText("No historical output recorded in Germany", { exact: false })
      ).toBeTruthy()
    );
    expect(screen.getByLabelText("Market scope")).toBeTruthy();
  });
});
