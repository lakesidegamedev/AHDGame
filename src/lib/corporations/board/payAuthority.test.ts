import { describe, expect, it } from "vitest";
import { ceoMaySetOwnSalary } from "./payAuthority";

const owner = "64b000000000000000000001";
const other = "64b000000000000000000002";

const singleOwnerCorp = {
  isPrivate: true,
  publicFloat: 0,
  shareholders: [{ shares: 10_000 }],
  ceoId: owner,
  ceoVacant: false,
};

describe("ceoMaySetOwnSalary", () => {
  it("lets the CEO of a 100%-private single-owner corporation set their own salary", () => {
    expect(ceoMaySetOwnSalary(singleOwnerCorp, owner)).toBe(true);
  });

  it("refuses anyone who is not the CEO", () => {
    expect(ceoMaySetOwnSalary(singleOwnerCorp, other)).toBe(false);
    expect(ceoMaySetOwnSalary(singleOwnerCorp, null)).toBe(false);
  });

  it("leaves pay with the board chair on multi-shareholder and public corporations", () => {
    expect(
      ceoMaySetOwnSalary(
        {
          ...singleOwnerCorp,
          shareholders: [{ shares: 6_000 }, { shares: 4_000 }],
        },
        owner
      )
    ).toBe(false);
    expect(ceoMaySetOwnSalary({ ...singleOwnerCorp, isPrivate: false }, owner)).toBe(false);
    expect(ceoMaySetOwnSalary({ ...singleOwnerCorp, publicFloat: 0.2 }, owner)).toBe(false);
  });

  it("never applies to a state-owned national corporation", () => {
    expect(ceoMaySetOwnSalary({ ...singleOwnerCorp, countryOwnerId: "US" }, owner)).toBe(false);
  });

  it("requires a seated CEO", () => {
    expect(ceoMaySetOwnSalary({ ...singleOwnerCorp, ceoVacant: true }, owner)).toBe(false);
    expect(ceoMaySetOwnSalary({ ...singleOwnerCorp, ceoId: null }, owner)).toBe(false);
  });
});
