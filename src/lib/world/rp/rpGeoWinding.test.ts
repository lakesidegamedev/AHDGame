import { readFileSync } from "node:fs";
import path from "node:path";
import { geoArea } from "d3-geo";
import { describe, expect, it } from "vitest";

const RP_GEOJSON_FILES = [
  "public/usa-rp-regions.json",
  "public/cn-rp-regions.json",
  "public/ru-rp-regions.json",
] as const;

describe("RP macro-region GeoJSON spherical winding", () => {
  it.each(RP_GEOJSON_FILES)("%s has non-inverted features (< 1 hemisphere each)", (relPath) => {
    const absPath = path.resolve(process.cwd(), relPath);
    const fc = JSON.parse(readFileSync(absPath, "utf8")) as {
      features: Array<{
        id?: string;
        properties?: { id?: string; name?: string };
        geometry: Parameters<typeof geoArea>[0];
      }>;
    };
    expect(fc.features.length).toBeGreaterThan(0);
    for (const feat of fc.features) {
      const area = geoArea(feat as unknown as Parameters<typeof geoArea>[0]);
      const label = feat.id ?? feat.properties?.id ?? feat.properties?.name ?? "unknown";
      expect(area, `${relPath}:${label} winding appears inverted (area=${area})`).toBeGreaterThan(
        0
      );
      expect(
        area,
        `${relPath}:${label} exceeds one hemisphere (area=${area}), likely CCW/inverted for d3-geo`
      ).toBeLessThan(2 * Math.PI);
    }
  });
});
