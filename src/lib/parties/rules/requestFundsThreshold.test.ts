import { describe, expect, it } from "vitest";
import { exceedsRequestFundsThreshold } from "./requestFundsThreshold";

describe("party fund request threshold", () => {
  it("leaves requests without a configured limit on the existing path", () => {
    expect(exceedsRequestFundsThreshold(100, null)).toBe(false);
    expect(exceedsRequestFundsThreshold(100, undefined)).toBe(false);
  });
  it("applies the extra policy only above the limit, including zero", () => {
    expect(exceedsRequestFundsThreshold(99, 100)).toBe(false);
    expect(exceedsRequestFundsThreshold(100, 100)).toBe(false);
    expect(exceedsRequestFundsThreshold(101, 100)).toBe(true);
    expect(exceedsRequestFundsThreshold(1, 0)).toBe(true);
  });
});
