import { describe, expect, it } from "vitest";
import { sumSettledGarnishment } from "./statusGarnishment";

describe("settled income garnishment", () => {
  it("counts each source once when an event has multiple currency rows", () => {
    expect(
      sumSettledGarnishment([
        { meta: { garnishmentSource: "ceo_dividend", garnishedInternal: 125 } },
        { meta: { garnishmentSource: "ceo_dividend", garnishedInternal: 125 } },
        { meta: { garnishmentSource: "bond_coupon", garnishedInternal: 40 } },
        { meta: { garnishmentSource: "bond_coupon", garnishedInternal: 40 } },
      ])
    ).toBe(165);
  });
  it("accepts legacy internal totals and ignores rows that cannot identify a source", () => {
    expect(
      sumSettledGarnishment([
        { meta: { garnishmentSource: "ceo_dividend", incomeInternalApplied: 20 } },
        { meta: { garnishmentSource: "ceo_dividend", incomeInternalApplied: 20 } },
        { meta: { garnishedInternal: 100 } },
        { meta: { garnishmentSource: "bond_coupon", garnishedInternal: NaN } },
      ])
    ).toBe(20);
    expect(sumSettledGarnishment([])).toBe(0);
  });
});
