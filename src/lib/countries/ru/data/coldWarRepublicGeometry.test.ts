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
