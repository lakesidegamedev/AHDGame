import { describe, expect, it } from "vitest";
import { applyAnnualDepartmentAppropriation } from "./annualAppropriations";

describe("annual discretionary appropriations", () => {
  const demand = { publicServices: 75, infrastructure: 25, benefits: 125 };
  const controls = {
    publicServices: "adjustable",
    infrastructure: "adjustable",
    benefits: "required",
  } as const;

  it("caps discretionary authority while preserving the standing obligation", () => {
    expect(applyAnnualDepartmentAppropriation(demand, controls, 40)).toEqual({
      publicServices: 30,
      infrastructure: 10,
      benefits: 125,
    });
  });

  it("gives an explicit zero only to discretionary programs", () => {
    expect(applyAnnualDepartmentAppropriation(demand, controls, 0)).toEqual({
      publicServices: 0,
      infrastructure: 0,
      benefits: 125,
    });
  });

  it("preserves demand when the limit is higher", () => {
    expect(applyAnnualDepartmentAppropriation(demand, controls, 200)).toEqual(demand);
  });
});
