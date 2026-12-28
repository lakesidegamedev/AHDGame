import { describe, expect, it } from "vitest";
import {
  GLOBE_BORDER_PALETTE,
  OMNIATLAS_NAME_COLORS,
  POLITICAL_COUNTRY_COLORS,
  resolveGlobeBorderStyle,
  resolvePoliticalFillColor,
} from "./politicalMapColors";

describe("politicalMapColors", () => {
  it("gives canonical Omniatlas colors to major powers", () => {
    expect(resolvePoliticalFillColor({ countryId: "US", featureId: "840" })).toBe("#66cc33");
    expect(resolvePoliticalFillColor({ countryId: "UK", featureId: "826" })).toBe("#ff6699");
    expect(resolvePoliticalFillColor({ countryId: "FR", featureId: "250" })).toBe("#3366ff");
    expect(resolvePoliticalFillColor({ countryId: "DE", featureId: "276" })).toBe("#999999");
    expect(resolvePoliticalFillColor({ countryId: "RU", featureId: "643" })).toBe("#9966cc");
    expect(resolvePoliticalFillColor({ countryId: "CN", featureId: "156" })).toBe("#ffcc33");
    expect(resolvePoliticalFillColor({ countryId: "JP", featureId: "392" })).toBe("#cc6600");
    expect(resolvePoliticalFillColor({ countryId: "IT", featureId: "380" })).toBe("#339900");
    expect(resolvePoliticalFillColor({ countryId: "ES", featureId: "724" })).toBe("#cccc00");
    expect(resolvePoliticalFillColor({ countryId: "AT", featureId: "040" })).toBe("#ff6633");
    expect(resolvePoliticalFillColor({ countryId: "TW", featureId: "158" })).toBe("#009999");
    expect(POLITICAL_COUNTRY_COLORS.US).not.toBe(POLITICAL_COUNTRY_COLORS.UK);
  });

  it("matches unmapped background nations by Omniatlas name lookup", () => {
    expect(resolvePoliticalFillColor({ featureId: "056", featureName: "Belgium" })).toBe(
      OMNIATLAS_NAME_COLORS.belgium
    );
    expect(resolvePoliticalFillColor({ featureId: "208", featureName: "Denmark" })).toBe("#cc3333");
    expect(resolvePoliticalFillColor({ featureId: "818", featureName: "Egypt" })).toBe("#99cc00");
  });

  it("applies Cold War era overrides consistently with Omniatlas", () => {
    expect(
      resolvePoliticalFillColor({ countryId: "RU", featureId: "643", preset: "1979-default" })
    ).toBe("#9966cc");
    expect(
      resolvePoliticalFillColor({ countryId: "DD", featureId: "278", preset: "1953-default" })
    ).toBe("#996666");
    expect(
      resolvePoliticalFillColor({ countryId: "RU", featureId: "643", preset: "2027-default" })
    ).toBe(POLITICAL_COUNTRY_COLORS.RU);
  });

  it("deterministically colors unmapped background countries from the Omniatlas palette", () => {
    const a = resolvePoliticalFillColor({ featureId: "999", featureName: "Atlantis" });
    const b = resolvePoliticalFillColor({ featureId: "999", featureName: "Atlantis" });
    const c = resolvePoliticalFillColor({ featureId: "998", featureName: "Elbonia" });
    expect(a).toBe(b);
    expect(a.startsWith("#")).toBe(true);
    expect(a.length).toBe(7);
    expect(c.startsWith("#")).toBe(true);
    expect(c.length).toBe(7);
  });

  it("enforces the player and war border hierarchy", () => {
    const playerPeace = resolveGlobeBorderStyle({ isPlayer: true, isAtWar: false });
    expect(playerPeace.stroke).toBe(GLOBE_BORDER_PALETTE.playerPeace);
    expect(playerPeace.isPlayerHighlight).toBe(true);
    expect(playerPeace.isWarBorder).toBe(false);

    const playerWar = resolveGlobeBorderStyle({ isPlayer: true, isAtWar: true });
    expect(playerWar.stroke).toBe(GLOBE_BORDER_PALETTE.playerWar);
    expect(playerWar.isPlayerHighlight).toBe(true);
    expect(playerWar.isWarBorder).toBe(true);
    expect(playerWar.strokeDasharray).toBeTruthy();

    const aiWar = resolveGlobeBorderStyle({ isPlayer: false, isAtWar: true });
    expect(aiWar.stroke).toBe(GLOBE_BORDER_PALETTE.aiWar);
    expect(aiWar.isPlayerHighlight).toBe(false);
    expect(aiWar.isWarBorder).toBe(true);
    expect(aiWar.stroke).not.toBe(playerWar.stroke);

    const aiPeace = resolveGlobeBorderStyle({ isPlayer: false, isAtWar: false });
    expect(aiPeace.stroke).toBe(GLOBE_BORDER_PALETTE.normal);
    expect(aiPeace.isPlayerHighlight).toBe(false);
    expect(aiPeace.isWarBorder).toBe(false);
  });
});
