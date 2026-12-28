import { describe, it, expect } from "vitest";
import { nppCorpSpawnPlan } from "./seedNppCorporations";
import type { CountryId } from "@/lib/constants/countries";

describe("nppCorpSpawnPlan (1953-default)", () => {
  const plan = nppCorpSpawnPlan("1953-default", 1953);
  const byId = new Map(plan.map((p) => [p.countryId, p]));

  it("gives the US and UK 1 corp per sector", () => {
    expect(byId.get("US")?.perSectorCount).toBe(1);
    expect(byId.get("UK")?.perSectorCount).toBe(1);
  });

  it("gives every other market democracy 2 corps per sector, playable or not", () => {
    const marketDemocracies: CountryId[] = [
      "DE",
      "JP",
      "IE",
      "BR",
      "NG",
      "FR",
      "IT",
      "SE",
      "TR",
      "GR",
      "AT",
      "FI",
    ];
    for (const c of marketDemocracies) {
      expect(byId.get(c)?.perSectorCount, `${c} should be 2/sector`).toBe(2);
    }
  });

  it("excludes planned economies (SOEs come from the budget seeders)", () => {
    // The three union republics are planned economies too: their state
    // enterprises come from the budget seeders, not the market-corp spawner.
    const planned: CountryId[] = [
      "RU",
      "CN",
      "DD",
      "PL",
      "HU",
      "CS",
      "RO",
      "BG",
      "YU",
      "UKR",
      "BLR",
      "BAL",
    ];
    for (const c of planned) {
      expect(byId.has(c), `${c} should not spawn market corps`).toBe(false);
    }
  });

  it("assigns every planned country a valid HQ region", () => {
    for (const p of plan) expect(p.hqState.length).toBeGreaterThan(0);
  });

  it("spawns corporations for the materialized 2019 player/economy tiers", () => {
    const plan = nppCorpSpawnPlan("2019-default", 2019);
    expect(plan.length).toBeGreaterThan(0);
    expect(plan.map((entry) => entry.countryId)).toEqual(
      expect.arrayContaining(["US", "UK", "JP", "DE", "IE", "CN"])
    );
  });
});

describe("nppCorpSpawnPlan (2027-default)", () => {
  const plan = nppCorpSpawnPlan("2027-default", 2027);

  it("opens the player and NPP-run countries with 3 competitors per sector", () => {
    expect(plan.map((entry) => entry.countryId).sort()).toEqual(
      [
        "AR",
        "AT",
        "AU",
        "BG",
        "BR",
        "CA",
        "CN",
        "DE",
        "ES",
        "FI",
        "FR",
        "GR",
        "HU",
        "IE",
        "IN",
        "IR",
        "IT",
        "JP",
        "KR",
        "MX",
        "NG",
        "PL",
        "RO",
        "RU",
        "SA",
        "SE",
        "TR",
        "TW",
        "UK",
        "UKR",
        "US",
        "ZA",
      ].sort()
    );
    expect(plan.every((entry) => entry.perSectorCount === 3)).toBe(true);
  });

  it("leaves NPP-run countries without corporations in earlier presets", () => {
    const earlier = nppCorpSpawnPlan("2019-default", 2019);
    expect(earlier.some((entry) => entry.perSectorCount === 0)).toBe(false);
    expect(nppCorpSpawnPlan("2023-default", 2023)).toEqual([]);
  });
});
