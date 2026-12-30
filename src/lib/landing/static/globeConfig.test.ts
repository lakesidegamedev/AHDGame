import { describe, expect, it } from "vitest";
import { getEraConfig } from "@/components/landing/eraThemes";
import { buildGlobeConfig } from "./globeConfig";

describe("buildGlobeConfig", () => {
  it("ships the era preset, country id map and active wars for political colors", () => {
    const era = getEraConfig(2027);
    const config = buildGlobeConfig(era, new Set<string>(), { US: 12 }, ["RU", "UKR"], "full");
    expect(config.preset).toBe("2027-default");
    expect(config.countryIds["840"]).toBe("US");
    expect(config.countryIds["826"]).toBe("UK");
    expect(config.warIds).toEqual(["RU", "UKR"]);
    expect(config.markers.find((marker) => marker.id === "US")?.count).toBe(12);
  });

  it("defaults war ids to an empty list when none load", () => {
    const config = buildGlobeConfig(getEraConfig(1979), new Set<string>(), {});
    expect(config.preset).toBe("1979-default");
    expect(config.warIds).toEqual([]);
  });
});
