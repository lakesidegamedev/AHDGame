import { describe, expect, it } from "vitest";
import { ERA_CONFIGS, getEraConfig } from "./eraThemes";

describe("2027 era config", () => {
  const config = ERA_CONFIGS["2027"];

  it("no longer reuses the 2023 copy", () => {
    const old = ERA_CONFIGS["2023"];
    expect(config.id).toBe("2027");
    expect(config.heroDek).not.toBe(old.heroDek);
    expect(config.eraChips).not.toEqual(old.eraChips);
    expect(config.playSectionDek).not.toBe(old.playSectionDek);
    expect(config.worldSectionDek).not.toBe(old.worldSectionDek);
    for (const text of [config.heroDek, ...config.eraChips]) {
      expect(text).not.toMatch(/Ukraine|inflation/i);
    }
    expect(getEraConfig(2027)).toBe(config);
  });

  it("opens the United States and Canada to players and no one else", () => {
    const playable = Object.entries(config.accessMap)
      .filter(([, access]) => access.enabledForPlayers)
      .map(([id]) => id)
      .sort();
    expect(playable).toEqual(["CA", "US"]);
  });

  it("lists two player nations, thirty computer-run simulations and no background", () => {
    const byTier = (tier: string) =>
      config.nations
        .filter((nation) => nation.tier === tier)
        .map((nation) => nation.id)
        .sort();
    expect(byTier("player")).toEqual(["CA", "US"]);
    expect(byTier("npp")).toEqual([
      "AR",
      "AT",
      "AU",
      "BG",
      "BR",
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
      "ZA",
    ]);
    expect(byTier("background")).toHaveLength(0);
    expect(config.nations).toHaveLength(32);
    expect(new Set(config.nations.map((nation) => nation.id)).size).toBe(32);
  });

  it("keeps background countries out of the access map, so the globe does not name them", () => {
    for (const nation of config.nations.filter((n) => n.tier === "background")) {
      expect(config.accessMap[nation.id], nation.id).toBeUndefined();
    }
  });

  it("templates the playable count in the world copy", () => {
    expect(config.worldSectionDek).toContain("{playableCount}");
  });

  it("does not use the 2019 roster", () => {
    const ids = config.nations.map((nation) => nation.id);
    expect(ids).toContain("CA");
    expect(ids).toContain("IN");
    expect(ids).toContain("AU");
    expect(ids).toContain("KR");
    expect(ids).toContain("TW");
    expect(ids).toContain("SA");
    expect(ids).toContain("IR");
    expect(ids).toContain("MX");
    expect(ids).toContain("ZA");
    expect(ids).toHaveLength(32);
  });

  it("groups its country list by tier, not by Cold War bloc", () => {
    expect(config.rosterGrouping).toBe("tier");
    expect(ERA_CONFIGS["1991"].rosterGrouping).toBeUndefined();
  });

  it("switches to Realpolitik Mode when regionMode is rp while keeping full 2027 unchanged", () => {
    const rp = getEraConfig(2027, "rp");
    expect(rp.label).toBe("Realpolitik Mode · 2027");
    expect(rp.heroHeadline).toContain("A World Divided.");
    expect(rp.nations.filter((n) => n.tier === "player")).toHaveLength(20);
    expect(rp.nations.filter((n) => n.tier === "background")).toHaveLength(12);
    expect(rp.nations.filter((n) => n.tier === "npp")).toHaveLength(0);
    expect(rp.broadcast?.tierCounts).toEqual({ player: 20, background: 12 });
    expect(rp.accessMap.CA).toBeUndefined();
    expect(rp.accessMap.PL).toBeUndefined();
    expect(rp.accessMap.SE).toBeUndefined();
    expect(rp.accessMap.CN?.enabledForPlayers).toBe(true);
    expect(getEraConfig(2027, "full")).toBe(config);
  });

  it("names Canada's institutions in the feature tiles", () => {
    expect(config.tileBodies?.ballot).toContain("House of Commons");
    expect(config.tileBodies?.markets).toContain("Canadian dollar");
  });
});
