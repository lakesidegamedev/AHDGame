import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CampaignGeo, CampaignGeoShard } from "@/app/campaign-manager/map/geoSource";
import { CA_GEOGRAPHY_REGIONS } from "./rules/localGeography";
import { loadSubdivisionFile } from "@/lib/maps/subdivisionData";
import { getSubdivisionMode } from "@/lib/maps/subdivisionConfig";

function svgRings(path: string) {
  expect(path.endsWith("Z")).toBe(true);
  return path
    .slice(0, -1)
    .split("Z")
    .map((ring) => {
      expect(ring.startsWith("M")).toBe(true);
      return ring
        .slice(1)
        .split("L")
        .map((point) => point.split(",").map(Number));
    });
}

describe("Canadian Campaign Manager geography", () => {
  const assetDir = "public/geo/campaign-manager";
  const overview = readFileSync(`${assetDir}/ca.json`);
  const geo: CampaignGeo = JSON.parse(overview.toString("utf8"));

  it("keeps the qualified national overview small with closed, nondegenerate province rings", () => {
    expect(overview.byteLength).toBeLessThan(500_000);
    expect(geo.supportedPresets).toEqual(["2027-default"]);
    expect(Object.keys(geo.regions).sort()).toEqual([...CA_GEOGRAPHY_REGIONS].sort());
    expect(geo.units).toBeNull();
    expect(geo.clipUnitsToRegions).toBe(true);
    for (const [id, region] of Object.entries(geo.regions)) {
      expect(region.shard).toBe(`ca/${id}.json`);
      expect(region.nb.every((other) => other !== id && geo.regions[other])).toBe(true);
      const [x0, y0, x1, y1] = region.bb;
      expect(x0 >= 0 && y0 >= 0 && x1 <= geo.w && y1 <= geo.h).toBe(true);
      const rings = svgRings(region.d);
      expect(
        rings.every((ring) => {
          const twiceArea = ring.reduce((sum, [x, y], i) => {
            const [nextX, nextY] = ring[(i + 1) % ring.length];
            return sum + x * nextY - nextX * y;
          }, 0);
          return (
            ring.length >= 3 &&
            Math.abs(twiceArea) > 0.00001 &&
            ring.every(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1)
          );
        })
      ).toBe(true);
      const points = rings.flat();
      // Zero-area source rings can extend beyond the drawable coast.
      expect(Math.min(...points.map(([x]) => x)) - x0).toBeLessThan(1);
      expect(x1 - Math.max(...points.map(([x]) => x))).toBeLessThan(1);
      expect(Math.min(...points.map(([, y]) => y)) - y0).toBeLessThan(1);
      expect(y1 - Math.max(...points.map(([, y]) => y))).toBeLessThan(1);
    }
  });

  it("keeps both complete local layers with a detailed clip in each province shard", async () => {
    const counts: Record<string, number> = {};
    for (const region of CA_GEOGRAPHY_REGIONS) {
      const overviewRegion = geo.regions[region];
      const shard: CampaignGeoShard = JSON.parse(
        readFileSync(`${assetDir}/${overviewRegion.shard}`, "utf8")
      );
      expect(shard.d.startsWith("M") && shard.d.endsWith("Z")).toBe(true);
      expect(shard.d.length).toBeGreaterThan(overviewRegion.d.length);
      expect(Object.keys(shard.unitsByLayer)).toEqual(Object.keys(geo.unitLayers!));
      for (const [layerName, layer] of Object.entries(geo.unitLayers!)) {
        expect(Object.keys(layer)).toEqual(["unitLabelPlural"]);
        const source = (await loadSubdivisionFile(`subdivisions/ca/${layerName}`, region, {
          preset: "2027-default",
        }))!;
        const units = shard.unitsByLayer[layerName];
        expect(units.map((u) => [u.id, u.n])).toEqual(
          source.subdivisions.map((u) => [u.id, u.name])
        );
        counts[layerName] = (counts[layerName] ?? 0) + units.length;
        for (const unit of units) {
          expect(
            svgRings(unit.d).every((ring) =>
              ring.every((point) => point.length === 2 && point.every(Number.isFinite))
            )
          ).toBe(true);
        }
      }
    }
    expect(counts).toEqual({ "federal-ridings": 343, "census-divisions": 293 });
  });

  it("matches the election map authority without assigning federal ridings to provincial races", () => {
    for (const [type, layer] of Object.entries(geo.unitLayerByType!)) {
      expect(getSubdivisionMode("CA", type)?.config.dataDir.endsWith(layer)).toBe(true);
    }
    expect(geo.unitLayerByType).toEqual({
      caCommons: "federal-ridings",
      snap_caCommons: "federal-ridings",
      special_caCommons: "federal-ridings",
      provincialLegislature: "census-divisions",
      governor: "census-divisions",
      special_governor: "census-divisions",
      regionalCouncil: "census-divisions",
    });
  });
});
