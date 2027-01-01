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
  it("draws one shaded, named region where the world runs the country as one", async () => {
    const ukRaces = buildRaceIndex(
      [
        election({
          id: "uk",
          electionType: "commons",
          state: "UK_ALL",
          countryId: "UK",
          cands: [
            { id: "a", name: "Labour", party: "1", share: 60 },
            { id: "b", name: "Conservative", party: "2", share: 40 },
          ],
        }),
      ],
      ctx
    );
    const onSelectRegion = vi.fn();
    const view = (regionId: string) => (
      <CampaignMap
        countryId="UK"
        countryName="United Kingdom"
        regionNoun="Region"
        races={ukRaces}
        filter={{
          type: "commons",
          stage: "all",
          regionId,
          query: "",
          regionNames: { UK_ALL: "United Kingdom" },
        }}
        selectedRace={regionId === "ALL" ? null : ukRaces[0]}
        onSelectRegion={onSelectRegion}
      />
    );
    renderWithElectionsMessages(view("ALL"));
    const region = await screen.findByRole("button", { name: /United Kingdom.*1/ });
    expect(region.getAttribute("d")).toBe("M0,0H10V10ZM11,0H20V10Z");
    const shade = region.getAttribute("fill");
    fireEvent.click(region);
    expect(onSelectRegion).toHaveBeenCalledWith("UK_ALL");
    cleanup();
    renderWithElectionsMessages(view("UK_ALL"));
    const picked = await screen.findByRole("button", { name: /United Kingdom.*1/ });
    expect(picked.getAttribute("fill")).toBe(shade);
    expect(fetch).not.toHaveBeenCalled();
  });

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

describe("CampaignMap Canadian regional geometry", () => {
  const overviewPath = "M0,0L10,0L10,10Z";
  const detailedPath = "M0,0L10,0L10,10L0,10ZM2,2L4,2L4,4L2,4Z";
  const canadaGeo: CampaignGeo = {
    ...geo,
    units: null,
    clipUnitsToRegions: true,
    regions: {
      CA_NT: {
        n: "Northwest Territories",
        d: overviewPath,
        bb: [0, 0, 10, 10],
        nb: ["CA_NU"],
        shard: "ca/CA_NT.json",
      },
      CA_NU: {
        n: "Nunavut",
        d: "M10,0L20,0L20,10Z",
        bb: [10, 0, 20, 10],
        nb: ["CA_NT"],
        shard: "ca/CA_NU.json",
      },
      CA_BC: {
        n: "British Columbia",
        d: overviewPath,
        bb: [0, 10, 10, 20],
        nb: [],
        shard: "ca/CA_BC.json",
      },
      CA_ON: {
        n: "Ontario",
        d: overviewPath,
        bb: [10, 10, 20, 20],
        nb: [],
        shard: "ca/CA_ON.json",
      },
      CA_NS: {
        n: "Nova Scotia",
        d: overviewPath,
        bb: [20, 10, 30, 20],
        nb: [],
        shard: "ca/CA_NS.json",
      },
    },
    unitLayerByType: {
      caCommons: "federal-ridings",
      special_caCommons: "federal-ridings",
      provincialLegislature: "census-divisions",
    },
    unitLayers: {
      "federal-ridings": { unitLabelPlural: "Federal ridings" },
      "census-divisions": { unitLabelPlural: "Census divisions" },
    },
  };

  function shardResponse(name: string) {
    return new Response(
      JSON.stringify({
        d: detailedPath,
        unitsByLayer: {
          "federal-ridings": [{ id: "fed", n: `${name} riding`, d: overviewPath }],
          "census-divisions": [{ id: "cd", n: `${name} division`, d: overviewPath }],
        },
      })
    );
  }

  function renderCanada(regionId = "ALL") {
    geoResult = canadaGeo;
    const onSelectRegion = vi.fn();
    const makeMap = (region: string, type = "caCommons", preset = "2027-default") => (
      <CampaignMap
        countryId="CA"
        preset={preset}
        countryName="Canada"
        regionNoun="Province or territory"
        races={[]}
        selectedRace={null}
        onSelectRegion={onSelectRegion}
        filter={{ type, stage: "all", regionId: region, query: "", regionNames: {} }}
      />
    );
    const { rerender } = renderWithElectionsMessages(makeMap(regionId));
    return {
      onSelectRegion,
      show(region: string, type?: string, preset?: string) {
        rerender(makeMap(region, type, preset));
      },
    };
  }

  it("opens on the overview, then loads and reuses a provincial clip and both layers", async () => {
    vi.mocked(fetch).mockImplementation(async () => shardResponse("Northwest Territories"));
    const { onSelectRegion, show } = renderCanada();
    const province = await screen.findByRole("button", { name: "Northwest Territories, no race" });
    expect(province.getAttribute("d")).toBe(overviewPath);
    expect(document.querySelector("clipPath")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(province);
    expect(onSelectRegion).toHaveBeenCalledWith("CA_NT");
    show("CA_NT");

    const riding = await screen.findByRole("button", { name: "Northwest Territories riding" });
    expect(province.getAttribute("d")).toBe(detailedPath);
    expect(province.getAttribute("fill-rule")).toBe("evenodd");
    const clip = document.querySelector("clipPath");
    expect(clip?.firstElementChild?.getAttribute("d")).toBe(detailedPath);
    expect(clip?.firstElementChild?.getAttribute("clip-rule")).toBe("evenodd");
    expect(riding.parentElement?.getAttribute("clip-path")).toBe(`url(#${clip?.id})`);
    expect(screen.getByText("1 Federal ridings")).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith("/geo/campaign-manager/ca/CA_NT.json", expect.anything());

    show("CA_NT", "special_caCommons");
    expect(screen.getByRole("button", { name: "Northwest Territories riding" })).toBeTruthy();
    show("CA_NT", "provincialLegislature");
    expect(screen.getByRole("button", { name: "Northwest Territories division" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Northwest Territories riding" })).toBeNull();
    expect(screen.getByText("1 Census divisions")).toBeTruthy();
    show("CA_NT", "caSenate");
    expect(screen.queryByRole("button", { name: "Northwest Territories division" })).toBeNull();

    show("ALL");
    expect(province.getAttribute("d")).toBe(overviewPath);
    expect(document.querySelector("clipPath")).toBeNull();
    show("CA_NT");
    expect(
      await screen.findByRole("button", { name: "Northwest Territories riding" })
    ).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps a late shard out of a different province and reuses it on return", async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockImplementation((url) =>
      String(url).endsWith("CA_NU.json") ? promise : Promise.resolve(shardResponse("BC"))
    );
    const { show } = renderCanada("CA_NU");
    expect(await screen.findByText("Loading local boundaries")).toBeTruthy();
    show("CA_BC");
    expect(await screen.findByRole("button", { name: "BC riding" })).toBeTruthy();
    await act(async () => resolve(shardResponse("Nunavut")));
    expect(screen.queryByRole("button", { name: "Nunavut riding" })).toBeNull();
    expect(screen.getByRole("button", { name: "BC riding" })).toBeTruthy();

    show("CA_NU");
    expect(await screen.findByRole("button", { name: "Nunavut riding" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "BC riding" })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("retries a failed shard without losing the selected province", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response("", { status: 404 }))
      .mockImplementation(async () => shardResponse("Ontario"));
    renderCanada("CA_ON");
    expect(await screen.findByText("Local boundaries could not load.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ontario, no race" }).getAttribute("d")).toBe(
      overviewPath
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Ontario riding" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("drops pending details when the preset changes", async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReturnValue(promise);
    const { show } = renderCanada("CA_NS");
    expect(await screen.findByText("Loading local boundaries")).toBeTruthy();
    geoResult = null;
    show("CA_NS", "caCommons", "1991-default");
    expect(
      await screen.findByText("Local boundary coverage is unavailable for this starting period.")
    ).toBeTruthy();
    await act(async () => resolve(shardResponse("Nova Scotia")));
    expect(screen.queryByRole("button", { name: "Nova Scotia riding" })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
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

it("toggles into Momentum mode and renders up/down vertical bars and legend from candidate momentum", async () => {
  const momRaces = buildRaceIndex(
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
    ],
    ctx
  ).map((r) => ({
    ...r,
    candidates: [
      { ...r.candidates[0], momentum: 18 },
      { ...r.candidates[1], momentum: -12 },
    ],
  }));

  renderWithElectionsMessages(
    <CampaignMap
      countryId="UK"
      countryName="United Kingdom"
      regionNoun="Region"
      races={momRaces}
      filter={{
        type: "commons",
        stage: "general",
        regionId: "ALL",
        query: "",
        regionNames: { LON: "London" },
      }}
      selectedRace={momRaces[0]}
      onSelectRegion={() => {}}
    />
  );

  const momentumBtn = await screen.findByRole("button", { name: "Momentum" });
  expect(momentumBtn.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(momentumBtn);

  expect(momentumBtn.getAttribute("aria-pressed")).toBe("true");
  const glyph = await screen.findByTestId("momentum-bar-glyph");
  const rects = glyph.querySelectorAll("rect");
  expect(rects).toHaveLength(2);
  expect(rects[0].getAttribute("data-direction")).toBe("up");
  expect(rects[1].getAttribute("data-direction")).toBe("down");
  expect(screen.getByTestId("campaign-momentum-legend")).toBeTruthy();
});
