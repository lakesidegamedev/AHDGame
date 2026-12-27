import { describe, expect, it } from "vitest";
import { detectSanctionsEvasionChannels } from "./sanctionsEvasion";

describe("detectSanctionsEvasionChannels", () => {
  it("flags neutral intermediaries that trade with both enforcer and sanctioned target", () => {
    const channels = detectSanctionsEvasionChannels({
      embargoes: [
        { sourceCountry: "US", targetCountry: "RU", commodity: "all", mode: "block" },
        { sourceCountry: "DE", targetCountry: "RU", commodity: "all", mode: "block" },
      ],
      candidateCountries: ["US", "DE", "RU", "BR", "TR"],
      currentTurn: 10,
      tradeVolumeByCountry: { BR: 2, TR: 1.5 },
    });

    const brUs = channels.find(
      (c) =>
        c.enforcerCountry === "US" && c.sanctionedCountry === "RU" && c.intermediaryCountry === "BR"
    );
    expect(brUs).toBeDefined();
    expect(brUs?.secondarySanctionEligible).toBe(true);
    expect(channels.some((c) => c.intermediaryCountry === "DE" && c.enforcerCountry === "US")).toBe(
      false
    );
  });
});
