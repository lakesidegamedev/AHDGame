import { describe, expect, it } from "vitest";
import { formatRaceInRegion, formatRaceRegion } from "./raceLocationLabel";

describe("raceLocationLabel", () => {
  it("names the race type and US state instead of raw ids", () => {
    expect(formatRaceInRegion("stateSenate", "OH")).toBe("State Senate race in Ohio");
  });

  it("falls back to the id for an unknown US region", () => {
    expect(formatRaceRegion("ZZ")).toBe("ZZ");
  });

  it("leaves no run-together words", () => {
    expect(formatRaceInRegion("stateSenate", "OH")).not.toMatch(/inOH|StateSenateelection/);
  });

  it("formats national races cleanly", () => {
    expect(formatRaceRegion("UKR", "UKR")).toBe("National");
    expect(formatRaceInRegion("president", "UKR", "UKR")).toBe("President race in Ukraine");
  });

  it("formats RP macro-regions from the manifest", () => {
    expect(formatRaceRegion("UKR_ALL", "UKR")).toBe("Ukraine");
    expect(formatRaceRegion("IR_ALL", "IR")).toBe("Iran");
    expect(formatRaceRegion("US_NE", "US")).toBe("Northeast");
    expect(formatRaceRegion("CN_NOR", "CN")).toBe("North China");
    expect(formatRaceRegion("RU_EUR", "RU")).toBe("European Russia");
  });

  it("formats RU, UKR, NG, and DD sub-national regions and display-only office types", () => {
    expect(formatRaceRegion("CEN", "RU")).toBe("Central Russia");
    expect(formatRaceRegion("UKR_KYI", "UKR")).toBe("Kyiv and the North");
    expect(formatRaceRegion("NORTH_WEST", "NG")).toBe("North-West");
    expect(formatRaceRegion("SN", "DD")).toBe("Sachsen");
    expect(formatRaceInRegion("radaDeputy", "UKR_ALL", "UKR")).toBe(
      "Verkhovna Rada race in Ukraine"
    );
    expect(formatRaceInRegion("dumaDeputy", "RU_EUR", "RU")).toBe(
      "State Duma race in European Russia"
    );
    expect(formatRaceInRegion("federationCouncilMember", "CEN", "RU")).toBe(
      "Federation Council race in Central Russia"
    );
  });
});
