import type { GeoFeature } from "@/components/maps/RegionalGeoMap";

type Coordinate = readonly [number, number];
type Ring = readonly Coordinate[];

function ringsOf(geometry: GeoFeature["geometry"]): Ring[] {
  if (!geometry || !Array.isArray(geometry.coordinates)) return [];
  if (geometry.type === "Polygon") return geometry.coordinates as Ring[];
  if (geometry.type === "MultiPolygon") return (geometry.coordinates as Ring[][]).flat();
  return [];
}

function mapPoint([longitude, latitude]: Coordinate): string {
  return `${Math.round(longitude * 100_000)},${Math.round(latitude * 100_000)}`;
}

/** A shared boundary segment proves adjacency. A shared point alone does not. */
export function sharedRegionBorders(features: readonly GeoFeature[]): Map<string, Set<string>> {
  const regionsBySegment = new Map<string, Set<string>>();
  for (const feature of features) {
    const region = feature.properties?.regionCode;
    if (!region) continue;
    for (const ring of ringsOf(feature.geometry)) {
      for (let i = 1; i < ring.length; i++) {
        const first = mapPoint(ring[i - 1]);
        const second = mapPoint(ring[i]);
        if (first === second) continue;
        const segment = first < second ? `${first}:${second}` : `${second}:${first}`;
        const regions = regionsBySegment.get(segment) ?? new Set<string>();
        regions.add(region);
        regionsBySegment.set(segment, regions);
      }
    }
  }

  const neighbors = new Map<string, Set<string>>();
  for (const regions of regionsBySegment.values()) {
    if (regions.size < 2) continue;
    for (const region of regions) {
      const bordering = neighbors.get(region) ?? new Set<string>();
      for (const other of regions) {
        if (other !== region) bordering.add(other);
      }
      neighbors.set(region, bordering);
    }
  }
  return neighbors;
}
