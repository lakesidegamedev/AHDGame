import { describe, expect, it } from "vitest";
import { getCountryConfig } from "@/lib/constants/countries";
import { RU_GEOGRAPHY } from "../geography";
import { RU_2027 } from "./2027";
import { ruRegions2027 } from "../data/ruRegions2027";
import { UKR_2027 } from "../../ukr/eras/2027";

describe("RU 2027 government and geography", () => {
  it("authors a presidential-federation override for the modern preset", () => {
    expect(RU_2027.preset).toBe("2027-default");
    const config = RU_2027.config;
    expect(config?.flagEmoji).toBe("🇷🇺");
    expect(config?.executiveRealmPhrase).toBe("the Russian Federation");
    expect(config?.regionLabel).toBe("Region");
    expect(config?.regionLabelPlural).toBe("Regions");
    expect(config?.subNationalChamber).toBeUndefined();
    expect(config?.hasLeaderConfidenceModel).toBe(false);
    expect(config?.confidenceVoteMechanism).toBe(false);
    expect(config?.governmentType).toBe("presidential");
    expect(config?.governmentTypeLabel).toBe("Presidential Federation");
    expect(config?.rulingPartyId).toBeUndefined();
    expect(config?.headOfStateSelection).toBeUndefined();
    expect(config?.legislature?.bicameral).toBe(true);
    expect(config?.legislature?.lowerChamber.seats).toBe(450);
    expect(config?.legislature?.lowerChamber.elected).toBe(true);
    expect(config?.legislature?.upperChamber?.seats).toBe(178);
    expect(config?.legislature?.upperChamber?.elected).toBe(false);
    expect(config?.coalitionThreshold).toBe(226);
    expect(config?.executiveTitle).toBe("President");
    expect(config?.headOfStateTitle).toBe("President");
    expect(config?.electionSystems?.headOfState).toBe("fptp");
    expect(config?.majorPartyIds).toEqual(["er", "kprf", "ldpr", "srzp", "np"]);
    expect(config?.exchangeKind).toBe("market");
    expect(config?.centralGovernmentLabel).toBe("Federal Government");
    expect(config?.usdExchangeRate).toBeCloseTo(0.01081, 5);

    const merged = getCountryConfig("RU", "2027-default");
    expect(merged.flagEmoji).toBe("🇷🇺");
    expect(merged.executiveRealmPhrase).toBe("the Russian Federation");
    expect(merged.regionLabel).toBe("Region");
    expect(merged.regionLabelPlural).toBe("Regions");
    expect(merged.subNationalChamber).toBeUndefined();
    expect(merged.hasLeaderConfidenceModel).toBe(false);
    expect(merged.confidenceVoteMechanism).toBe(false);
    expect(merged.governmentType).toBe("presidential");
    expect(merged.legislature.lowerChamber.seats).toBe(450);
    expect(RU_GEOGRAPHY.regionBundles["2027-default"]).toBe(ruRegions2027);

    const serialized = JSON.stringify({
      flagEmoji: merged.flagEmoji,
      executiveRealmPhrase: merged.executiveRealmPhrase,
      regionLabel: merged.regionLabel,
      regionLabelPlural: merged.regionLabelPlural,
      legislature: merged.legislature,
      tagline: merged.tagline,
      descriptor: merged.descriptor,
      centralGovernmentLabel: merged.centralGovernmentLabel,
      executiveLabel: merged.executiveLabel,
    });
    expect(serialized).not.toContain("🇸🇺");
    expect(serialized).not.toContain("Soviet");
    expect(serialized).not.toContain("Presidium");
  });

  it("sets modern Ukrainian metadata without Soviet confidence or sub-national leftovers", () => {
    expect(UKR_2027.config?.flagEmoji).toBe("🇺🇦");
    expect(UKR_2027.config?.executiveRealmPhrase).toBe("Ukraine");
    expect(UKR_2027.config?.regionLabel).toBe("Region");
    expect(UKR_2027.config?.regionLabelPlural).toBe("Regions");
    expect(UKR_2027.config?.subNationalChamber).toBeUndefined();
    expect(UKR_2027.config?.hasLeaderConfidenceModel).toBe(false);
    expect(UKR_2027.config?.confidenceVoteMechanism).toBe(false);
  });

  it("keeps the Cold War presets on their one-party institutions and regions", () => {
    const expectedSeats = { "1953-default": 526, "1979-default": 559 } as const;
    for (const preset of ["1953-default", "1979-default"] as const) {
      const config = getCountryConfig("RU", preset);
      expect(config.governmentType).toBe("onePartyState");
      expect(config.legislature.lowerChamber.seats).toBe(expectedSeats[preset]);
      expect(config.exchangeKind).toBe("stateRegister");
      expect(RU_GEOGRAPHY.regionBundles[preset]).not.toBe(ruRegions2027);
    }
  });

  it("keeps the 1991 Congress distinct from the modern Federal Assembly", () => {
    const config = getCountryConfig("RU", "1991-default");
    expect(config.governmentType).toBe("parliamentaryRepublic");
    expect(config.legislature.lowerChamber.seats).toBe(2_250);
    expect(config.legislature.bicameral).toBe(false);
    expect(config.exchangeKind).toBe("stateRegister");
  });
});
