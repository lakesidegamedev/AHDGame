import { describe, expect, it } from "vitest";
import {
  checkDynamicSuccessorCollision,
  dynamicUsSuccessorId,
  hasNewEnglandBlocConflict,
} from "./dynamicSuccessors";

describe("dynamicSuccessors rules", () => {
  it("preserves bespoke TX/CA ids and derives R-prefixed ids for other states", () => {
    expect(dynamicUsSuccessorId("TX")).toBe("RTX");
    expect(dynamicUsSuccessorId("CA")).toBe("RCA");
    expect(dynamicUsSuccessorId("OH")).toBe("ROH");
    expect(dynamicUsSuccessorId("fl")).toBe("RFL");
    expect(checkDynamicSuccessorCollision(["OH", "FL", "NY", "WA", "CO", "AK", "HI"])).toEqual([]);
  });

  it("enforces mutual exclusivity between NE_BLOC and individual member states", () => {
    expect(hasNewEnglandBlocConflict(["ME"], "NE_BLOC")).toBe(true);
    expect(hasNewEnglandBlocConflict(["NE_BLOC"], "MA")).toBe(true);
    expect(hasNewEnglandBlocConflict(["TX"], "NE_BLOC")).toBe(false);
    expect(hasNewEnglandBlocConflict(["NE_BLOC"], "OH")).toBe(false);
  });
});
