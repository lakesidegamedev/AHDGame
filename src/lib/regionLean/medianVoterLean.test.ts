import { describe, expect, it } from "vitest";
import {
  medianVoterLeanFromScalar,
  medianVoterLeanLabel,
  medianVoterLeanTone,
} from "./medianVoterLean";

describe("medianVoterLean", () => {
  it("buckets scalar leans into all 7 coarse labels", () => {
    expect(medianVoterLeanFromScalar(-4.2)).toBe("Far Left");
    expect(medianVoterLeanFromScalar(-2.1)).toBe("Left");
    expect(medianVoterLeanFromScalar(-0.8)).toBe("Center Left");
    expect(medianVoterLeanFromScalar(0)).toBe("Center");
    expect(medianVoterLeanFromScalar(0.8)).toBe("Center Right");
    expect(medianVoterLeanFromScalar(2.1)).toBe("Right");
    expect(medianVoterLeanFromScalar(4.2)).toBe("Far Right");
  });

  it("handles same-sign and mixed economic and social signs without splitting them", () => {
    expect(medianVoterLeanLabel(0.3, 1.2)).toBe("Center Right");
    expect(medianVoterLeanTone(0.3, 1.2)).toBe(0.75);
    expect(medianVoterLeanLabel(-1.49, 0.61)).toBe("Center Left");
    expect(medianVoterLeanTone(-1.49, 0.61)).toBe(-1.49);
    expect(medianVoterLeanLabel(-0.2, 0.2)).toBe("Center");
  });
});
