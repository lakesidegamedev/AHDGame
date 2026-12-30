import { describe, expect, it } from "vitest";
import {
  buildEmbargoPreview,
  buildPosturePreview,
  buildWarDeclarationPreview,
} from "./diplomacyPreview";

describe("diplomacyPreview rules", () => {
  it("reports mutual-defence allies triggered by a war declaration", () => {
    const preview = buildWarDeclarationPreview({
      actorCountryId: "RU",
      targetCountryId: "DE",
      currentTurn: 12,
      currentYear: 2027,
      preset: "2027-default",
      defenceContext: {
        pacts: [
          {
            organizationId: "NATO",
            organizationName: "NATO",
            basis: "posture",
            memberJoinedTurn: new Map([
              ["DE", 0],
              ["UK", 0],
              ["US", 0],
            ]),
          },
        ],
        blocs: {},
        enabled: new Set(["US", "UK", "DE", "RU"]),
      },
    });

    expect(preview.triggersCollectiveDefence).toBe(true);
    expect(preview.triggeredDefenders.map((d) => d.countryId).sort()).toEqual(["UK", "US"]);
    expect(preview.warnings.some((w) => w.includes("Mutual defence activates"))).toBe(true);
    expect(preview.tensionNote).toContain("High world-tension spike");
  });

  it("flags cross-border investment lockout for comprehensive embargoes", () => {
    const preview = buildEmbargoPreview({
      actorCountryId: "US",
      targetCountryId: "CN",
      commodity: "all",
      currentTurn: 10,
      currentYear: 2027,
      preset: "2027-default",
    });

    expect(preview.comprehensive).toBe(true);
    expect(preview.blocksCrossBorderInvestment).toBe(true);
    expect(preview.investmentBlockReason).toContain("Active comprehensive trade sanctions");
  });

  it("returns metric deltas and mutual-defence flag for Article 5 posture", () => {
    const preview = buildPosturePreview({
      organizationId: "NATO",
      posture: "article5",
    });

    expect(preview.commitsMutualDefence).toBe(true);
    expect(preview.metricDeltas).toEqual({
      militaryReadiness: 6,
      civilLiberties: -3,
      gdpGrowth: -0.4,
    });
  });
});
