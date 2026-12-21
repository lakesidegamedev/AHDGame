import { describe, expect, it } from "vitest";
import { COUNTRY_CONFIGS, COUNTRY_ORDER } from "./constants/countries";
import { deriveHighestOfficeRank, officeRank } from "./character/deriveHighestOffice";
import {
  HEAD_OF_GOVERNMENT_OFFICE_KEYS,
  isHeadOfGovernmentOfficeType,
} from "./character/headOfGovernmentKeys";

describe("HEAD_OF_GOVERNMENT_OFFICE_KEYS", () => {
  it("matches every rank-8 national head of government across all countries", () => {
    const rank8Keys = new Set<string>();
    for (const countryId of COUNTRY_ORDER) {
      for (const office of COUNTRY_CONFIGS[countryId].officeTypes) {
        if (officeRank(office.key) === 8) {
          rank8Keys.add(office.key);
        }
      }
    }
    expect([...rank8Keys].sort()).toEqual([...HEAD_OF_GOVERNMENT_OFFICE_KEYS].sort());
    expect(isHeadOfGovernmentOfficeType("primeMinister")).toBe(true);
    expect(isHeadOfGovernmentOfficeType("president")).toBe(true);
    expect(isHeadOfGovernmentOfficeType("senate")).toBe(false);
    expect(
      deriveHighestOfficeRank({ currentOffice: { type: "taoiseach" }, careerHistory: [] })
    ).toBe(8);
  });
});
