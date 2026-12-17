import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { GeoFeature } from "@/components/maps/RegionalGeoMap";
import { sharedRegionBorders } from "./sharedRegionBorders";

function region(code: string, coordinates: [number, number][]): GeoFeature {
  return {
    properties: { regionCode: code },
    geometry: { type: "Polygon", coordinates: [coordinates] },
  };
}

describe("shared region borders", () => {
  it("joins boundaries in either direction and ignores corner contacts", () => {
    const left = region("left", [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ]);
    const right = region("right", [
      [1, 0],
      [2, 0],
      [2, 1],
      [1, 1],
      [1, 0],
    ]);
    const corner = region("corner", [
      [2, 1],
      [3, 1],
      [3, 2],
      [2, 1],
    ]);
    const borders = sharedRegionBorders([left, right, corner]);
    expect(borders.get("left")).toEqual(new Set(["right"]));
    expect(borders.get("right")).toEqual(new Set(["left"]));
    expect(borders.has("corner")).toBe(false);
  });

  it("finds the Irish land border in the shipped geometry", () => {
    const { features } = JSON.parse(readFileSync("public/british-isles-regions.json", "utf8")) as {
      features: GeoFeature[];
    };
    const borders = sharedRegionBorders(features);
    expect(borders.get("NIR")).toContain("DON");
    expect(borders.get("NIR")).not.toContain("LON");
  });
});
