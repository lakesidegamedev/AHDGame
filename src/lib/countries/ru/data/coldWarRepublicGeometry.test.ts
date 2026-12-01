import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import * as pcMod from "polygon-clipping";
import { computeRegionBlobs, type RegionOverlayFeature } from "@/lib/maps/regionOverlay";
import { COLD_WAR_REPUBLIC_SOURCES } from "./coldWarRepublicAggregation";

const polygonClipping = ((pcMod as { default?: unknown }).default ?? pcMod) as Parameters<
  typeof computeRegionBlobs
>[3];

// The Ukraine shard includes post-1954 Crimea; do not treat it as a 1953 border.
describe("Cold War republic geometry inputs", () => {
  it("can union every existing 1979 source polygon once into its aggregate republic", () => {
    const files = ["ua", "blr", "bal"];
    const features = files.flatMap((name) => {
      const shard = JSON.parse(readFileSync(`public/${name}-regions.json`, "utf8"));
      return shard.features as RegionOverlayFeature[];
    });
    const sourceIds = COLD_WAR_REPUBLIC_SOURCES.flatMap((row) => [...row.regions]);
    expect(features.map((f) => f.properties?.regionCode).sort()).toEqual(sourceIds.sort());
    const ownership = Object.fromEntries(
      COLD_WAR_REPUBLIC_SOURCES.flatMap((row) => row.regions.map((id) => [id, row.id]))
    );
    const { blobs } = computeRegionBlobs(
      [{ baseCountryIds: ["804", "112", "233", "428", "440"], features }],
      ownership,
      {},
      polygonClipping,
      true
    );
    expect([...blobs.keys()].sort()).toEqual(COLD_WAR_REPUBLIC_SOURCES.map((r) => r.id).sort());
    for (const shape of blobs.values()) expect(shape.length).toBeGreaterThan(0);
  });
});

it("exposes aggregate shapes by ID without changing the selected world shards", async () => {
  const { allRegionCodes, REGION_SHARDS, shardForRegion, shardsForRegions } =
    await import("@/lib/maps/regionManifest");
  const aggregateIds = COLD_WAR_REPUBLIC_SOURCES.map((row) => row.id);
  const shard = shardForRegion("SU_UKR");
  expect(shard?.url).toBe("/soviet-republic-regions.json");
  expect(shardsForRegions(aggregateIds)).toEqual([shard]);
  expect(REGION_SHARDS).not.toContain(shard);
  for (const id of aggregateIds) expect(allRegionCodes()).not.toContain(id);
  const geo = JSON.parse(readFileSync(`public${shard!.url}`, "utf8"));
  expect(
    geo.features
      .map((feature: { properties: { regionCode: string } }) => feature.properties.regionCode)
      .sort()
  ).toEqual([...aggregateIds].sort());
  expect(
    geo.features.every(
      (feature: { geometry: { type: string; coordinates: unknown[] } }) =>
        feature.geometry.type === "MultiPolygon" && feature.geometry.coordinates.length > 0
    )
  ).toBe(true);
});

it("stores exactly the authored polygons for every aggregate", () => {
  type Polygon = number[][][];
  type Feature = { id: string; geometry: { coordinates: Polygon[] } };
  const clip = ((pcMod as { default?: unknown }).default ?? pcMod) as {
    union: (first: Polygon, ...rest: Polygon[]) => Polygon[];
    xor: (a: Polygon[], b: Polygon[]) => Polygon[];
  };
  const source = ["ua", "blr", "bal"].flatMap(
    (name) =>
      (JSON.parse(readFileSync(`public/${name}-regions.json`, "utf8")) as { features: Feature[] })
        .features
  );
  const generated = (
    JSON.parse(readFileSync("public/soviet-republic-regions.json", "utf8")) as {
      features: Feature[];
    }
  ).features;
  for (const republic of COLD_WAR_REPUBLIC_SOURCES) {
    const polygons = source
      .filter((f) => (republic.regions as readonly string[]).includes(f.id))
      .flatMap((f) => f.geometry.coordinates);
    const expected = clip.union(polygons[0], ...polygons.slice(1));
    const actual = generated.find((f) => f.id === republic.id);
    expect(actual).toBeDefined();
    expect(clip.xor(expected, actual!.geometry.coordinates)).toEqual([]);
  }
});
