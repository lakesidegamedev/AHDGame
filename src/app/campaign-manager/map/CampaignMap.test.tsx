// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithElectionsMessages } from "@/lib/test-utils/renderWithElectionsMessages";
import { buildRaceIndex, type RaceFilter } from "@/lib/campaignManager/rules/raceIndex";
import { election } from "@/lib/campaignManager/rules/__fixtures__/election";
import type { CampaignGeo } from "./geoSource";

const geo: CampaignGeo = {
  w: 100,
  h: 100,
  unitSource: "static",
  unitOffsetY: 0,
  regions: {
    LON: { n: "London", d: "M0,0H10V10Z", bb: [0, 0, 10, 10], nb: ["SEE"] },
    SEE: { n: "South East", d: "M11,0H20V10Z", bb: [11, 0, 20, 10], nb: ["LON"] },
  },
  units: {
    LON: [
      { id: "u1", n: "Battersea", d: "M0,0H5V5Z" },
      { id: "u2", n: "Barking", d: "M5,5H10V10Z" },
    ],
    SEE: [{ id: "u3", n: "Dover", d: "M11,0H20V10Z" }],
  },
};
let geoResult: CampaignGeo | null = geo;
vi.mock("./geoSource", async (orig) => ({
  ...(await orig<typeof import("./geoSource")>()),
  loadCampaignGeo: vi.fn(async () => geoResult),
}));

import { CampaignMap } from "./CampaignMap";

const ctx = { currentTurn: 10, nationalChamberKeys: ["commons"] };
const races = buildRaceIndex(
  [
    election({
      id: "lon",
      electionType: "commons",
      state: "LON",
      countryId: "UK",
      cands: [
        { id: "a", name: "Labour", party: "1", share: 60, isYou: true },
        { id: "b", name: "Conservative", party: "2", share: 40 },
      ],
    }),
    election({
      id: "see",
      electionType: "commons",
      state: "SEE",
      countryId: "UK",
      cands: [
        { id: "c", name: "Con", party: "2", share: 55 },
        { id: "d", name: "Lab", party: "1", share: 45 },
      ],
    }),
  ],
  ctx
);

const results = {
  viewBox: "0 0 1 1",
  unitLabel: "Constituency",
  unitLabelPlural: "Constituencies",
  subdivisions: [
    {
      id: "u1",
      name: "Battersea",
      path: "",
      votes: { a: 70, b: 30 },
      margin: 40,
      winner: "a",
      baselineLeader: "P1",
    },
    {
      id: "u2",
      name: "Barking",
      path: "",
      votes: { a: 55, b: 45 },
      margin: 10,
      winner: "a",
      baselineLeader: "P2",
    },
  ],
  candidateNames: { a: "Labour", b: "Conservative" },
  candidateParties: { a: "1", b: "2" },
  partyColors: { "1": "#dc2626", "2": "#2563eb" },
};

beforeEach(() => {
  geoResult = geo;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.includes("/lon/state/LON/")
        ? new Response(JSON.stringify(results))
        : new Response("{}", { status: 404 })
    )
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderMap(
  filter: Partial<RaceFilter> = {},
  selectedKey: string | null = null,
  turn?: number
) {
  const onSelectRegion = vi.fn();
  const onCanvass = vi.fn();
  const f: RaceFilter = {
    type: "commons",
    stage: "all",
    regionId: "ALL",
    query: "",
    regionNames: { LON: "London", SEE: "South East" },
    ...filter,
  };
  renderWithElectionsMessages(
    <CampaignMap
      countryId="UK"
      turn={turn}
      countryName="United Kingdom"
      regionNoun="Region"
      races={races}
      filter={f}
      selectedRace={races.find((r) => r.key === selectedKey) ?? null}
      onSelectRegion={onSelectRegion}
      onCanvass={onCanvass}
    />
  );
  return { onSelectRegion, onCanvass };
}

describe("CampaignMap", () => {
  it("explains why Canadian map coverage is unavailable for a historical preset", async () => {
    geoResult = null;
    renderWithElectionsMessages(
      <CampaignMap
        countryId="CA"
        preset="1991-default"
        countryName="Canada"
        regionNoun="Region"
        races={[]}
        selectedRace={null}
        onSelectRegion={vi.fn()}
        filter={{ type: "caCommons", stage: "all", regionId: "ALL", query: "", regionNames: {} }}
      />
    );
    expect(
      await screen.findByText("Local boundary coverage is unavailable for this starting period.")
    ).toBeTruthy();
  });

  it("switches Canadian riding and census-division layers without borrowing federal districts", async () => {
    geoResult = {
      ...geo,
      clipUnitsToRegions: true,
      regions: {
        CA_NT: { n: "Northwest Territories", d: "M0,0H10V10Z", bb: [0, 0, 10, 10], nb: [] },
      },
      units: null,
      unitLayerByType: { caCommons: "federal-ridings", provincialLegislature: "census-divisions" },
      unitLayers: {
        "federal-ridings": {
          units: { CA_NT: [{ id: "CA-FED-2023-61001", n: "Federal riding", d: "M0,0H10V10Z" }] },
          unitLabelPlural: "Federal ridings",
        },
        "census-divisions": {
          units: { CA_NT: [{ id: "CA-CD-2021-6101", n: "Census division", d: "M0,0H5V5Z" }] },
          unitLabelPlural: "Census divisions",
        },
      },
    };
    const shared = {
      countryId: "CA",
      preset: "2027-default",
      countryName: "Canada",
      regionNoun: "Province or territory",
      races: [],
      selectedRace: null,
      onSelectRegion: vi.fn(),
    };
    const filter = {
      type: "caCommons",
      stage: "all" as const,
      regionId: "CA_NT",
      query: "",
      regionNames: { CA_NT: "Northwest Territories" },
    };
    const { rerender } = renderWithElectionsMessages(<CampaignMap {...shared} filter={filter} />);
    expect(await screen.findByRole("button", { name: "Federal riding" })).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Federal riding" })
        .parentElement?.getAttribute("clip-path")
    ).toMatch(/^url\(#campaign-region-/);
    expect(screen.getByText("1 Federal ridings")).toBeTruthy();
    rerender(<CampaignMap {...shared} filter={{ ...filter, type: "provincialLegislature" }} />);
    expect(await screen.findByRole("button", { name: "Census division" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Federal riding" })).toBeNull();
    expect(screen.getByText("1 Census divisions")).toBeTruthy();
  });

  it("shades each region by its race and zooms on click", async () => {
    const { onSelectRegion } = renderMap();
    const london = await screen.findByRole("button", { name: /London/ });
    expect(london.getAttribute("fill")).toMatch(/^rgb\(/);
    fireEvent.click(london);
    expect(onSelectRegion).toHaveBeenCalledWith("LON");
  });

  it("loads the selected race's sub-units and opens a call card", async () => {
    renderMap({ regionId: "LON" }, "lon");
    await waitFor(() =>
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        "/api/elections/lon/state/LON/subdivision-results"
      )
    );
    fireEvent.click(await screen.findByRole("button", { name: /Battersea/ }));
    expect(screen.getByText(/^P1 hold · Safe$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Barking/ }));
    expect(screen.getByText(/^P1 gain from P2 · Likely$/)).toBeTruthy();
    expect(screen.getByText("2 Constituencies")).toBeTruthy();
  });

  it("shows no result for an outline without an assigned House seat", async () => {
    const projection = {
      ...results,
      mode: "seatOrdered",
      subdivisions: [
        { id: "u1", winner: "a", margin: 0 },
        { id: "u2", winner: "", margin: 0 },
      ],
    };
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes("/lon/state/LON/")
        ? new Response(JSON.stringify(projection))
        : new Response("{}", { status: 404 })
    );

    renderMap({ regionId: "LON" }, "lon", 217);
    fireEvent.click(await screen.findByRole("button", { name: /Battersea.*Safe/ }));
    expect(screen.getByText("P1 · Safe")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Barking/ }));
    expect(screen.getByText("No results for this area yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Barking" })).toBeTruthy();
  });

  it("offers canvassing only in the player's own race", async () => {
    const mine = renderMap({ regionId: "LON" }, "lon");
    fireEvent.click(await screen.findByRole("button", { name: /Battersea/ }));
    fireEvent.click(screen.getByRole("button", { name: "Canvass voters here" }));
    expect(mine.onCanvass).toHaveBeenCalled();
    cleanup();
    renderMap({ regionId: "SEE" }, "see");
    await screen.findByRole("button", { name: /Dover/ });
    fireEvent.click(screen.getByRole("button", { name: /Dover/ }));
    expect(screen.queryByRole("button", { name: "Canvass voters here" })).toBeNull();
  });

  it("returns to the national map from the breadcrumb", async () => {
    const { onSelectRegion } = renderMap({ regionId: "LON" }, "lon");
    fireEvent.click(await screen.findByRole("button", { name: "United Kingdom" }));
    expect(onSelectRegion).toHaveBeenCalledWith("ALL");
  });

  it("says so when the map cannot load", async () => {
    geoResult = null;
    renderMap();
    expect(await screen.findByText("No map for this country yet.")).toBeTruthy();
  });
});

describe("CampaignMap with shapes served apart from results (US)", () => {
  it("draws a region's counties before its race has any results", async () => {
    geoResult = {
      w: 100,
      h: 100,
      unitSource: "results",
      unitOffsetY: 0,
      regions: { SEE: { n: "SEE", d: "M0,0H10V10Z", bb: [0, 0, 10, 10], nb: [] } },
      units: null,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.startsWith("/api/maps/subdivisions")
          ? new Response(
              JSON.stringify({
                viewBox: "0 0 1 1",
                unitLabel: "County",
                unitLabelPlural: "Counties",
                subdivisions: [
                  { id: "c1", name: "Aurora", path: "M0,0H5V5Z" },
                  { id: "c2", name: "Beadle", path: "M5,5H9V9Z" },
                ],
              })
            )
          : new Response("{}", { status: 404 })
      )
    );
    // A race no other test has loaded results for: the results cache is module-wide.
    renderMap({ regionId: "SEE" }, "see");
    fireEvent.click(await screen.findByRole("button", { name: "Aurora" }));
    expect(screen.getByText("No results for this area yet.")).toBeTruthy();
    expect(screen.getByText("2 Counties")).toBeTruthy();
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      "/api/maps/subdivisions?country=UK&type=commons&region=SEE",
      expect.anything()
    );
  });
});

describe("CampaignMap on a finished race", () => {
  it("says a finished race recorded no county results, and offers no canvassing", async () => {
    const done = buildRaceIndex(
      [
        election({
          id: "old",
          electionType: "commons",
          state: "LON",
          countryId: "UK",
          status: "resolved",
          isEnded: true,
          inGeneral: false,
          polling: { sharesPct: {} } as never,
          cands: [{ id: "a", name: "Labour", party: "1", isYou: true }],
        }),
      ],
      { ...ctx, includeFinal: true }
    );
    renderWithElectionsMessages(
      <CampaignMap
        countryId="UK"
        countryName="United Kingdom"
        regionNoun="Region"
        races={done}
        filter={{
          type: "commons",
          stage: "final",
          regionId: "LON",
          query: "",
          regionNames: { LON: "London" },
        }}
        selectedRace={done[0]}
        onSelectRegion={() => {}}
        onCanvass={() => {}}
      />
    );
    expect(await screen.findByText("No county results were recorded for this race.")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /Battersea/ }));
    expect(screen.queryByRole("button", { name: "Canvass voters here" })).toBeNull();
  });
});

describe("CampaignMap pan and zoom", () => {
  const mapGroup = () => {
    const svg = screen.getByRole("group", { name: /map/ });
    return svg.querySelector(":scope > g") as SVGGElement;
  };
  const scaleOf = (g: SVGGElement) => Number(/scale\(([\d.]+)\)/.exec(g.style.transform)?.[1]);

  beforeEach(() => {
    const proto = Element.prototype as unknown as Record<string, unknown>;
    proto.setPointerCapture ??= () => {};
    proto.releasePointerCapture ??= () => {};
  });

  it("zooms with the buttons and resets to the whole country", async () => {
    renderMap();
    await screen.findByRole("button", { name: /London/ });
    expect(scaleOf(mapGroup())).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(scaleOf(mapGroup())).toBeGreaterThan(1);
    fireEvent.click(screen.getByRole("button", { name: "Reset view" }));
    expect(scaleOf(mapGroup())).toBe(1);
  });

  it("zooms on the wheel instead of scrolling the page", async () => {
    // The geometry loads asynchronously. Flush the render and passive effects
    // so usePanZoom has attached its native wheel listener before dispatch.
    await act(async () => {
      renderMap();
    });
    await screen.findByRole("button", { name: /London/ });
    // The wheel listener attaches in a passive effect that can still be queued
    // when the map first appears; flush it before dispatching.
    await act(async () => {});
    const svg = screen.getByRole("group", { name: /map/ });
    const wheel = createEvent.wheel(svg, { deltaY: -100, clientX: 50, clientY: 50 });
    fireEvent(svg, wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(scaleOf(mapGroup())).toBeGreaterThan(1);
  });

  it("pans on a drag, and the drag's closing click does not pick a region", async () => {
    const { onSelectRegion } = renderMap();
    const london = await screen.findByRole("button", { name: /London/ });
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    const before = mapGroup().style.transform;
    fireEvent.pointerDown(london, { pointerId: 1, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(london, { pointerId: 1, clientX: 80, clientY: 70 });
    fireEvent.pointerUp(london, { pointerId: 1, clientX: 80, clientY: 70 });
    fireEvent.click(london);
    expect(mapGroup().style.transform).not.toBe(before);
    expect(onSelectRegion).not.toHaveBeenCalled();
    fireEvent.click(london);
    expect(onSelectRegion).toHaveBeenCalledWith("LON");
  });
});

it("shows the historical unsupported reason instead of only a generic geography notice", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            viewBox: "0 0 1 1",
            resultStatus: "unsupported",
            geometryAvailable: false,
            notice: "No riding placement was recorded.",
            subdivisions: [],
          })
        )
    )
  );
  const done = buildRaceIndex(
    [
      election({
        id: "unsupported-history",
        electionType: "commons",
        state: "LON",
        countryId: "UK",
        status: "resolved",
        isEnded: true,
        inGeneral: false,
        cands: [{ id: "a", name: "A", party: "1", share: 100 }],
      }),
    ],
    { ...ctx, includeFinal: true }
  );
  renderWithElectionsMessages(
    <CampaignMap
      countryId="UK"
      countryName="United Kingdom"
      regionNoun="Region"
      races={done}
      filter={{
        type: "commons",
        stage: "final",
        regionId: "LON",
        query: "",
        regionNames: { LON: "London" },
      }}
      selectedRace={done[0]}
      onSelectRegion={() => {}}
    />
  );
  expect(await screen.findByText("No riding placement was recorded.")).toBeTruthy();
});
