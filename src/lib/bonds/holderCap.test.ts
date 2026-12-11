import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import {
  sovereignBondCapError,
  sovereignBondRemainingCapacityUnits,
  currentHolderUnits,
  SOVEREIGN_BOND_HOLDER_CAP,
} from "./holderCap";

const buyer = new ObjectId();
const other = new ObjectId();

// `totalIssued` is denominated in currency (dollars), not units — sovereign.ts
// sets it to `normalizedIssueAmount` while `publicFloat` carries the unit count.
// Each unit is BOND_UNIT_FACE_VALUE (1000) currency, so 1_000_000 issued = 1000
// units and the 100% cap = 1000 units.
function bond(partial: Partial<Bond>): Bond {
  return {
    issuerType: "sovereign",
    faceValue: 1000,
    totalIssued: 1_000_000,
    holders: [],
    ...partial,
  } as unknown as Bond;
}

describe("sovereignBondCapError", () => {
  it("allows a purchase up to the full issue size", () => {
    // cap = 100% of 1000 units (1_000_000 / 1000 face) = 1000 units
    expect(sovereignBondCapError(bond({}), "characterId", buyer, 250)).toBeNull();
    expect(sovereignBondCapError(bond({}), "characterId", buyer, 1000)).toBeNull();
  });

  it("blocks a purchase that exceeds the cap", () => {
    const err = sovereignBondCapError(bond({}), "characterId", buyer, 1001);
    expect(err).toContain("Sovereign bond position limit");
  });

  it("counts the buyer's existing holding toward the cap", () => {
    const b = bond({ holders: [{ characterId: buyer, units: 800 } as never] });
    // already holds 800; +201 would reach 1001 > 1000 cap
    expect(sovereignBondCapError(b, "characterId", buyer, 201)).toContain("position limit");
    expect(sovereignBondCapError(b, "characterId", buyer, 200)).toBeNull();
  });

  it("does not cap another holder's units against this buyer", () => {
    const b = bond({ holders: [{ characterId: other, units: 900 } as never] });
    expect(sovereignBondCapError(b, "characterId", buyer, 1000)).toBeNull();
  });

  it("never caps corporate bonds", () => {
    const b = bond({ issuerType: "corporation", totalIssued: 1000 });
    expect(sovereignBondCapError(b, "characterId", buyer, 1000)).toBeNull();
  });

  it("no-ops when issue size is unknown", () => {
    expect(sovereignBondCapError(bond({ totalIssued: 0 }), "characterId", buyer, 1e9)).toBeNull();
  });

  it("currentHolderUnits reads the matching holder", () => {
    const b = bond({ holders: [{ characterId: buyer, units: 42 } as never] });
    expect(currentHolderUnits(b, "characterId", buyer)).toBe(42);
    expect(currentHolderUnits(b, "characterId", other)).toBe(0);
  });

  it("cap fraction is lifted to 100%", () => {
    expect(SOVEREIGN_BOND_HOLDER_CAP).toBe(1);
  });

  it("reports remaining capacity for fund allocators", () => {
    const fundId = new ObjectId();
    const b = bond({ holders: [{ fundId, units: 175 } as never] });
    expect(sovereignBondRemainingCapacityUnits(b, "fundId", fundId)).toBe(825);
  });
});
