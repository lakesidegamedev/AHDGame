import { describe, expect, it } from "vitest";
import { organizationOpeningRefusal } from "./organizationOpening";

describe("common party organization opening", () => {
  it("opens on the same initial turn in worlds without founding elections", () => {
    expect(organizationOpeningRefusal(1)).toMatch(/turn 49/);
    expect(organizationOpeningRefusal(48)).toMatch(/turn 49/);
    expect(organizationOpeningRefusal(49)).toBeUndefined();
  });

  it("waits for founding elections when they run beyond the initial delay", () => {
    expect(organizationOpeningRefusal(100, true)).toMatch(/founding elections/);
    expect(organizationOpeningRefusal(100, false)).toBeUndefined();
  });
});
