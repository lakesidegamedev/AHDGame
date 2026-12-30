import { describe, expect, it } from "vitest";
import { organizationOpeningRefusal } from "./organizationOpening";

describe("common party organization opening", () => {
  it("opens immediately from turn 1 with no 48-turn wait", () => {
    expect(organizationOpeningRefusal(1)).toBeUndefined();
    expect(organizationOpeningRefusal(48)).toBeUndefined();
    expect(organizationOpeningRefusal(49)).toBeUndefined();
  });

  it("does not block party organization during founding elections", () => {
    expect(organizationOpeningRefusal(1, true)).toBeUndefined();
    expect(organizationOpeningRefusal(100, true)).toBeUndefined();
    expect(organizationOpeningRefusal(100, false)).toBeUndefined();
  });
});
