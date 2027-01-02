import { describe, expect, it } from "vitest";
import { researchClimateByCountry, researchClimateFactor } from "./researchClimate";

describe("research climate", () => {
  it("never costs a company anything and stays under its ceiling", () => {
    expect(researchClimateFactor({ standing: undefined, frontierWins: 0 })).toBe(1);
    expect(researchClimateFactor({ standing: Number.NaN, frontierWins: 0 })).toBe(1);
    expect(researchClimateFactor({ standing: 50, frontierWins: 0 })).toBe(1.1);
    expect(researchClimateFactor({ standing: 100, frontierWins: 9 })).toBe(1.3);
  });

  it("averages a country's regions and credits only races a country won", () => {
    const climate = researchClimateByCountry(
      [
        { countryId: "US", standing: 20 },
        { countryId: "US", standing: 40 },
        { countryId: "DE", standing: undefined },
      ],
      ["country:US", "corporation:abc", undefined, "country:JP"]
    );
    expect(climate.get("US")).toBe(1.11);
    expect(climate.get("JP")).toBe(1.05);
    expect(climate.has("DE")).toBe(false);
  });
});
