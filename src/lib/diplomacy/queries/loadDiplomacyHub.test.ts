import { describe, expect, it } from "vitest";
import { buildRelationRows } from "./loadDiplomacyHub";

describe("buildRelationRows", () => {
  it("prioritizes war over sanctioned, tariff, and allied statuses for a pair", () => {
    const rows = buildRelationRows({
      wars: [{ sideA: ["US"], sideB: ["RU"] }],
      embargoes: [
        { sourceCountry: "US", targetCountry: "RU" },
        { sourceCountry: "UK", targetCountry: "CN" },
      ],
      tariffs: [{ countryId: "DE", targetOriginCountryId: "CN" }],
      memberships: [
        { organizationId: "NATO", countryId: "US" },
        { organizationId: "NATO", countryId: "UK" },
        { organizationId: "NATO", countryId: "RU" },
      ],
    });

    const byKey = new Map(rows.map((r) => [r.key, r]));
    expect(byKey.get("RU:US")?.status).toBe("war");
    expect(byKey.get("CN:UK")?.status).toBe("sanctioned");
    expect(byKey.get("CN:DE")?.status).toBe("tariff");
    expect(byKey.get("UK:US")?.status).toBe("allied");
    expect(rows[0].key).toBe("RU:US");
  });
});
