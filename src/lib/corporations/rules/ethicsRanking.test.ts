import { describe, expect, it } from "vitest";
import { computeCorporateEthicsScore, rankCorporationsByEthics } from "./ethicsRanking";

describe("ethicsRanking", () => {
  it("rewards high board reputation and penalizes scandals, antitrust, dilution, and restrictions", () => {
    const clean = computeCorporateEthicsScore({
      corporationId: "c1",
      name: "Civic Electric",
      boardReputation: 85,
    });
    const predatory = computeCorporateEthicsScore({
      corporationId: "c2",
      name: "Shadow Holdings",
      boardReputation: 15,
      boardScandals: 3,
      hasActiveAntitrustCase: true,
      hasAntitrustDivestiture: true,
      dilutiveIssuances: 3,
      shareBuybackAbuseCount: 2,
      operatingRestrictions: 2,
    });

    expect(clean.tier).toBe("exemplary");
    expect(clean.score).toBe(89);
    expect(predatory.tier).toBe("predatory");
    expect(predatory.score).toBe(0);
  });

  it("ranks corporations deterministically by score then name", () => {
    const ranked = rankCorporationsByEthics([
      { corporationId: "b", name: "Beta", boardReputation: 50 },
      { corporationId: "a", name: "Alpha", boardReputation: 50 },
      { corporationId: "c", name: "Gamma", boardReputation: 75 },
    ]);
    expect(ranked.map((r) => r.name)).toEqual(["Gamma", "Alpha", "Beta"]);
  });
});
