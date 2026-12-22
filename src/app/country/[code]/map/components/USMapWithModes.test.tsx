/** @vitest-environment happy-dom */
import { fireEvent, render, screen, waitFor, cleanup, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../../messages/en/elections.json";
import { getCountryConfig } from "@/lib/constants/countries";
import type { MapOverviewResponse } from "@/lib/map/overviewTypes";
import { RegionalGeoMap } from "@/components/maps/RegionalGeoMap";
import { ATLAS_STORAGE_KEY } from "./atlasModel";
import { USMapWithModes } from "./USMapWithModes";

let renderGeometry = false;
vi.mock("next/dynamic", () => ({
  default: () => (props: React.ComponentProps<typeof RegionalGeoMap>) =>
    renderGeometry ? (
      <RegionalGeoMap {...props} />
    ) : (
      <button onClick={() => props.onRegionClick?.("CA")}>Select California on map</button>
    ),
}));
vi.mock("@/components/BackButton", () => ({ default: () => null }));
vi.mock("@/components/Avatar", () => ({
  Avatar: ({ name }: { name: string }) => <span>{name.charAt(0)}</span>,
}));
vi.mock("./useResourceMapData", () => ({ useResourceMapData: () => ({}) }));
vi.mock("./useFreightDemandData", () => ({
  useFreightDemandData: () => ({ states: {}, turn: null }),
}));
vi.mock("./StateLeanPanel", () => ({ StateLeanPanel: () => null }));
const data: MapOverviewResponse = {
  regions: [
    { id: "CA", name: "California", population: 100, seats: 5, grouping: "West" },
    { id: "TX", name: "Texas", population: 200, seats: 3, grouping: "South" },
  ],
  house: {},
  senate: {},
  governor: {},
  partyOrg: {},
  approval: {},
  lean: {},
  presidential: {},
  electoralVotesByState: { CA: 55, TX: 38, DC: 3 },
  officeholders: {
    CA: [
      {
        id: "governor",
        office: "governor",
        name: "Example Governor",
        avatarUrl: "/portrait.png",
        party: "1",
        partyName: "Example Party",
        color: "#123456",
        seats: 1,
      },
    ],
  },
};
function mount() {
  const open = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <USMapWithModes mapData={data} config={getCountryConfig("US")} onRegionClick={open} />
    </NextIntlClientProvider>
  );
  return open;
}
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  renderGeometry = false;
  vi.unstubAllGlobals();
});
describe("US national atlas", () => {
  it("loads voter registration only when selected and shows recorded shares", async () => {
    const request = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          CA: {
            leadingParty: "2",
            leadingPartyName: "Example",
            leadColor: "#123456",
            share: 35,
            tooltip: ["Example: 35.0%", "Independent: 25.0%", "Unregistered: 20.0%"],
          },
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", request);
    mount();
    expect(request).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("combobox", { name: "Layer" }), {
      target: { value: "voterRegistration" },
    });
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        "/api/map/voter-registration?countryId=US",
        expect.anything()
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "Select California on map" }));
    await waitFor(() =>
      expect(screen.getAllByText("Independent: 25.0%").length).toBeGreaterThan(0)
    );
    expect(screen.getAllByText("Example: 35.0%").length).toBeGreaterThan(0);
    vi.unstubAllGlobals();
  });
  it("inspects a state in place and only navigates on the explicit state-page action", () => {
    const open = mount();
    fireEvent.change(screen.getByRole("combobox", { name: "Layer" }), {
      target: { value: "governor" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Select California on map" }));
    expect(screen.getByText("Example Governor")).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Open state page/ }));
    expect(open).toHaveBeenCalledWith("CA");
  });
  it("shows electoral allocation even without presidential results", () => {
    mount();
    fireEvent.change(screen.getByRole("combobox", { name: "Layer" }), {
      target: { value: "electoralAllocation" },
    });
    expect(screen.getByText("96 electoral votes · 49 to win")).toBeTruthy();
    expect(screen.getByText("Washington, DC: 3 electoral votes")).toBeTruthy();
    expect(screen.queryByText("Presidential Results")).toBeNull();
  });
  it("filters the table and exposes a no-results state", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Data table" }));
    expect(screen.getAllByRole("row")).toHaveLength(3);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "texas" } });
    expect(screen.getAllByRole("row")).toHaveLength(2);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "missing" } });
    expect(screen.getByText("No states match your search.")).toBeTruthy();
  });
  it("keeps the data table usable when map geometry fails", async () => {
    renderGeometry = true;
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    mount();

    expect(await screen.findByText("The map shapes could not load.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("main")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Data table" }));
    const table = within(screen.getByRole("table"));
    const texas = table.getByRole("button", { name: "Texas" });
    fireEvent.click(texas);
    expect(texas.closest("tr")?.getAttribute("aria-selected")).toBe("true");
  });
  it("restores the saved display without overwriting it with defaults", async () => {
    localStorage.setItem(
      ATLAS_STORAGE_KEY,
      JSON.stringify({ view: "table", labels: false, charts: false })
    );
    mount();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Data table" }).getAttribute("aria-pressed")).toBe(
        "true"
      )
    );
    expect(
      (screen.getByRole("checkbox", { name: "State labels" }) as HTMLInputElement).checked
    ).toBe(false);
    expect(JSON.parse(localStorage.getItem(ATLAS_STORAGE_KEY)!)).toEqual({
      view: "table",
      labels: false,
      charts: false,
    });
  });
  it("loads candidate momentum when Momentum layer is selected and displays race controls and tooltip details", async () => {
    const request = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          countryId: "US",
          types: [
            { type: "senate", label: "Senate", isNational: false },
            { type: "governor", label: "Governor", isNational: false },
          ],
          parties: [
            { id: "1", name: "Democratic Party", abbr: "DEM", color: "#3B82F6" },
            { id: "2", name: "Republican Party", abbr: "REP", color: "#EF4444" },
          ],
          races: [
            {
              key: "r-ca",
              electionId: "r-ca",
              electionType: "senate",
              raceLabel: "California Senate",
              regionId: "CA",
              regionLabel: "California",
              stage: "general",
              isPrimary: false,
              isNational: false,
              primaryPartyId: null,
              primaryPartyName: null,
              classNum: 1,
              cycle: 5,
              bars: [
                {
                  id: "c1",
                  name: "Alice",
                  partyId: "1",
                  partyAbbr: "DEM",
                  color: "#3B82F6",
                  support: 70,
                  momentum: 20,
                },
                {
                  id: "c2",
                  name: "Bob",
                  partyId: "2",
                  partyAbbr: "REP",
                  color: "#EF4444",
                  support: 40,
                  momentum: -10,
                },
              ],
            },
          ],
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", request);
    mount();
    expect(request).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("combobox", { name: "Layer" }), {
      target: { value: "momentum" },
    });

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        "/api/map/overview?countryId=US&mode=momentum",
        expect.anything()
      )
    );
    expect(await screen.findByTestId("momentum-layer-controls")).toBeTruthy();
    const legend = screen.getByTestId("momentum-legend");
    expect(legend).toBeTruthy();
    expect(legend.textContent).toContain("not vote share or polling");
    fireEvent.click(screen.getByRole("button", { name: "Select California on map" }));
    expect(screen.getByText("Alice (DEM): +20.0 (Support 70)")).toBeTruthy();
    expect(screen.getByText("Bob (REP): -10.0 (Support 40)")).toBeTruthy();
    vi.unstubAllGlobals();
  });
});
