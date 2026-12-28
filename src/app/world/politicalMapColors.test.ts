import { describe, expect, it } from "vitest";
import {
  GLOBE_BORDER_PALETTE,
  POLITICAL_COUNTRY_COLORS,
  resolveGlobeBorderStyle,
  resolvePoliticalFillColor,
} from "./politicalMapColors";

describe("politicalMapColors", () => {
  it("gives iconic Paradox-style colors to major countries", () => {
    expect(resolvePoliticalFillColor({ countryId: "UK", featureId: "826" })).toBe(
      POLITICAL_COUNTRY_COLORS.UK
    );
    expect(resolvePoliticalFillColor({ countryId: "US", featureId: "840" })).toBe(
      POLITICAL_COUNTRY_COLORS.US
    );
    expect(resolvePoliticalFillColor({ countryId: "FR", featureId: "250" })).toBe(
      POLITICAL_COUNTRY_COLORS.FR
    );
    expect(resolvePoliticalFillColor({ countryId: "DE", featureId: "276" })).toBe(
      POLITICAL_COUNTRY_COLORS.DE
    );
    expect(resolvePoliticalFillColor({ countryId: "UK", featureId: "826" })).not.toBe(
      resolvePoliticalFillColor({ countryId: "US", featureId: "840" })
    );
  });

  it("colors Cold War USSR red while keeping modern Russia green", () => {
    expect(
      resolvePoliticalFillColor({ countryId: "RU", featureId: "643", preset: "1979-default" })
    ).toBe("#9b3333");
    expect(
      resolvePoliticalFillColor({ countryId: "RU", featureId: "643", preset: "2027-default" })
    ).toBe(POLITICAL_COUNTRY_COLORS.RU);
  });

  it("deterministically colors background countries without returning grey defaults", () => {
    const a = resolvePoliticalFillColor({ featureId: "999", featureName: "Atlantis" });
    const b = resolvePoliticalFillColor({ featureId: "999", featureName: "Atlantis" });
    const c = resolvePoliticalFillColor({ featureId: "998", featureName: "Elbonia" });
    expect(a).toBe(b);
    expect(a).toMatch(/^#[0-9a-f]{6}$/);
    expect(c).toMatch(/^#[0-9a-f]{6}$/);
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
