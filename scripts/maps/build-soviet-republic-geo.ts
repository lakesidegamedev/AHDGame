import { readFileSync, writeFileSync } from "node:fs";
import * as pcModule from "polygon-clipping";
import { COLD_WAR_REPUBLIC_SOURCES } from "../../src/lib/countries/ru/data/coldWarRepublicAggregation";

type Polygon = number[][][];
type MultiPolygon = Polygon[];
type Feature = {
  properties: { regionCode: string };
  geometry: { type: "Polygon" | "MultiPolygon"; coordinates: Polygon | MultiPolygon };
};
const polygonClipping = ((pcModule as { default?: unknown }).default ?? pcModule) as {
  union: (first: Polygon, ...rest: Polygon[]) => MultiPolygon;
};
const features = ["ua", "blr", "bal"].flatMap(
  (name) =>
    (JSON.parse(readFileSync(`public/${name}-regions.json`, "utf8")) as { features: Feature[] })
      .features
);
const byId = new Map(features.map((feature) => [feature.properties.regionCode, feature]));
if (byId.size !== features.length) throw new Error("Duplicate source geometry");
const used = new Set<string>();
const output = COLD_WAR_REPUBLIC_SOURCES.map((republic) => {
  const polygons = republic.regions.flatMap((id) => {
    const feature = byId.get(id);
    if (!feature || used.has(id)) throw new Error(`Missing or duplicate geometry: ${id}`);
    used.add(id);
    return feature.geometry.type === "Polygon"
      ? [feature.geometry.coordinates as Polygon]
      : (feature.geometry.coordinates as MultiPolygon);
  });
  return {
    type: "Feature",
    id: republic.id,
    properties: { id: republic.id, na: republic.name, regionCode: republic.id },
    geometry: {
      type: "MultiPolygon",
      coordinates: polygonClipping
        .union(polygons[0], ...polygons.slice(1))
        .map((polygon) => polygon.map((ring) => [...ring].reverse())),
    },
  };
});
if (used.size !== features.length) throw new Error("Unmapped source geometry");
writeFileSync(
  "public/soviet-republic-regions.json",
  JSON.stringify({ type: "FeatureCollection", features: output })
);
