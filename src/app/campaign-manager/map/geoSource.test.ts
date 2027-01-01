import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/elections/[id]/blend/presMap/usStatesGeo", () => ({
  MAP_WIDTH: 960,
  MAP_HEIGHT: 600,
  COUNTY_OFFSET_Y: 50,
  loadUsStateGeo: vi.fn(async () => [
    { id: "OH", d: "M0,0Z", centroid: [5, 5], width: 10, height: 10, x0: 0, y0: 0 },
    { id: "PA", d: "M11,0Z", centroid: [16, 5], width: 10, height: 10, x0: 11, y0: 0 },
    { id: "CA", d: "M90,90Z", centroid: [95, 95], width: 10, height: 10, x0: 90, y0: 90 },
  ]),
}));

import { boxesTouch, geoForWorldRegions, loadCampaignGeo, loadCampaignRegion } from "./geoSource";

afterEach(() => vi.unstubAllGlobals());

describe("loadCampaignGeo", () => {
  it("loads only the Canadian overview for the qualified preset", async () => {
    const asset = {
      w: 100,
      h: 100,
      regions: {
        CA_NT: {
          n: "Northwest Territories",
          d: "M0,0Z",
          bb: [0, 0, 100, 100],
          nb: [],
          shard: "ca/CA_NT.json",
        },
      },
      units: null,
      supportedPresets: ["2027-default"],
      unitLayerByType: { caCommons: "federal-ridings", governor: "census-divisions" },
      unitLayers: {
        "federal-ridings": { unitLabelPlural: "Federal ridings" },
        "census-divisions": { unitLabelPlural: "Census divisions" },
      },
    };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(asset)));
    vi.stubGlobal("fetch", fetchMock);
    expect(await loadCampaignGeo("CA", "1991-default")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    const geo = await loadCampaignGeo("CA", "2027-default");
    expect(geo?.unitLayerByType?.caCommons).toBe("federal-ridings");
    expect(geo?.unitLayerByType?.governor).toBe("census-divisions");
    expect(geo?.regions.CA_NT.shard).toBe("ca/CA_NT.json");
    expect(geo?.units).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith("/geo/campaign-manager/ca.json", expect.anything());
    expect(await loadCampaignGeo("CA", "2027-default")).toBe(geo);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("has no map for a country without one", async () => {
    expect(await loadCampaignGeo("DE")).toBeNull();
  });

  it("builds US regions from the presidential state outlines, units from results", async () => {
    const geo = (await loadCampaignGeo("US"))!;
    expect(geo.w).toBe(960);
    expect(geo.unitSource).toBe("results");
    expect(geo.unitOffsetY).toBe(50);
    expect(geo.regions.OH.bb).toEqual([0, 0, 10, 10]);
    expect(geo.regions.OH.nb).toEqual(["PA"]);
    expect(geo.regions.CA.nb).toEqual([]);
  });

  it("reads the pre-projected UK and JP assets", async () => {
    const asset = {
      w: 975,
      h: 610,
      regions: { KAN: { n: "Kanto", d: "M0,0Z", bb: [0, 0, 5, 5], nb: [] } },
      units: { KAN: [{ id: "JP-13", n: "Tokyo", d: "M1,1Z" }] },
      frame: "M0,0H5",
    };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(asset)));
    vi.stubGlobal("fetch", fetchMock);
    const geo = (await loadCampaignGeo("JP"))!;
    expect(fetchMock).toHaveBeenCalledWith("/geo/campaign-manager/jp.json", expect.anything());
    expect(geo.unitSource).toBe("static");
    expect(geo.units?.KAN[0].id).toBe("JP-13");
    expect(geo.frame).toBe("M0,0H5");
  });

  it("returns null when an asset fails to load", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 }))
    );
    expect(await loadCampaignGeo("UK")).toBeNull();
  });
});

describe("geoForWorldRegions", () => {
  it("joins the states into the regions the world runs", async () => {
    const base = (await loadCampaignGeo("US"))!;
    const geo = geoForWorldRegions(base, "US", ["US_NE", "US_MW", "US_S", "US_W"]);
    expect(Object.keys(geo.regions)).toEqual(["US_NE", "US_MW", "US_W"]);
    expect(geo.regions.US_MW).toMatchObject({ n: "Midwest", d: "M0,0Z", nb: ["US_NE"] });
    expect(geo.regions.US_W.nb).toEqual([]);
    expect(geo).toMatchObject({ whole: true, units: null, unitSource: "static" });
  });

  it("makes one region of a country that is a single region", async () => {
    const base = (await loadCampaignGeo("US"))!;
    const geo = geoForWorldRegions(base, "UK", ["UK_ALL"]);
    expect(geo.regions.UK_ALL).toMatchObject({ n: "United Kingdom", bb: [0, 0, 100, 100] });
    expect(geo.regions.UK_ALL.d).toBe("M0,0ZM11,0ZM90,90Z");
  });

  it("leaves a world of full states alone", async () => {
    const base = (await loadCampaignGeo("US"))!;
    expect(geoForWorldRegions(base, "US", ["OH", "PA", "CA"])).toBe(base);
  });
});

describe("loadCampaignRegion", () => {
  const shard = {
    d: "M0,0L10,0L10,10ZM2,2L4,2L4,4Z",
    unitsByLayer: {
      "federal-ridings": [{ id: "CA-FED-2023-61001", n: "Riding", d: "M0,0L10,0L10,10Z" }],
      "census-divisions": [{ id: "CA-CD-2021-6101", n: "Division", d: "M0,0L5,0L5,5Z" }],
    },
  };

  it("deduplicates in-flight loads and caches the outline and layers together", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(shard)));
    vi.stubGlobal("fetch", fetchMock);
    const request = loadCampaignRegion("ca/CA_NT.json");
    expect(loadCampaignRegion("ca/CA_NT.json")).toBe(request);
    expect(await request).toEqual(shard);
    expect(loadCampaignRegion("ca/CA_NT.json")).toBe(request);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/geo/campaign-manager/ca/CA_NT.json",
      expect.anything()
    );
  });

  it("retries a failed download and caches the successful result", async () => {
    const fetchMock = vi
      .fn(async () => new Response(JSON.stringify(shard)))
      .mockResolvedValueOnce(new Response("", { status: 404 }))
      .mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    expect(await loadCampaignRegion("ca/CA_QC.json")).toBeNull();
    expect(await loadCampaignRegion("ca/CA_QC.json")).toBeNull();
    const loaded = await loadCampaignRegion("ca/CA_QC.json");
    expect(loaded).toEqual(shard);
    expect(await loadCampaignRegion("ca/CA_QC.json")).toBe(loaded);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe("boxesTouch", () => {
  it("counts boxes within slack as neighbours", () => {
    expect(boxesTouch([0, 0, 10, 10], [12, 0, 20, 10])).toBe(true);
    expect(boxesTouch([0, 0, 10, 10], [20, 0, 30, 10])).toBe(false);
  });
});
