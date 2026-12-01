import { describe, expect, it } from "vitest";
import {
  blocksForeignOperation,
  type ForeignOperationsRestriction,
} from "./foreignOperationsRestrictions";

const restrictions: ForeignOperationsRestriction[] = [
  { hostCountryId: "US", corporationId: "foreign", sectorType: "energy" },
];
const base = {
  restrictions,
  controlledByCorporationIds: ["foreign"],
  hostCountryId: "US",
  sectorType: "energy" as const,
};

describe("foreign operation restrictions", () => {
  it.each(["new_site", "convert_industry", "acquire_site"] as const)(
    "blocks %s by the named foreign company",
    (change) => expect(blocksForeignOperation({ ...base, change })).toBe(true)
  );
  it("preserves existing operations and their capacity", () => {
    expect(blocksForeignOperation({ ...base, change: "existing_site" })).toBe(false);
  });
  it("follows current control, including nested subsidiaries", () => {
    expect(
      blocksForeignOperation({
        ...base,
        change: "new_site",
        controlledByCorporationIds: ["sub", "middle", "foreign"],
      })
    ).toBe(true);
    expect(
      blocksForeignOperation({
        ...base,
        change: "new_site",
        controlledByCorporationIds: ["sub", "middle"],
      })
    ).toBe(false);
  });
  it("preserves a site spun off within the same restricted group", () => {
    const spinOff = {
      ...base,
      change: "spin_off" as const,
      controlledByCorporationIds: ["new-sub", "foreign"],
    };
    expect(
      blocksForeignOperation({ ...spinOff, priorSiteControllerIds: ["old-sub", "foreign"] })
    ).toBe(false);
    expect(blocksForeignOperation({ ...spinOff, priorSiteControllerIds: ["unrelated"] })).toBe(
      true
    );
    expect(
      blocksForeignOperation({
        ...spinOff,
        restrictions: [
          ...restrictions,
          { hostCountryId: "US", corporationId: "new-sub", sectorType: "energy" },
        ],
        priorSiteControllerIds: ["old-sub", "foreign"],
      })
    ).toBe(true);
  });

  it("does not extend to unrelated companies, industries or hosts", () => {
    const change = "new_site" as const;
    for (const other of [
      { controlledByCorporationIds: ["unrelated"] },
      { sectorType: "technology" as const },
      { hostCountryId: "DE" },
    ])
      expect(blocksForeignOperation({ ...base, change, ...other })).toBe(false);
  });
});
