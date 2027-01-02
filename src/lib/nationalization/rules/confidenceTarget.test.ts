import { describe, expect, it } from "vitest";
import { INVESTOR_CONFIDENCE_BASELINE } from "../constants";
import { CONFIDENCE_MAX_MOOD_PENALTY, investorConfidenceTarget } from "./confidenceTarget";

describe("investorConfidenceTarget", () => {
  it("rests at the baseline when nothing is wrong or nothing is known", () => {
    expect(investorConfidenceTarget({ mood: 60, scrutiny: 0 })).toBe(INVESTOR_CONFIDENCE_BASELINE);
    expect(investorConfidenceTarget({ mood: undefined, scrutiny: Number.NaN })).toBe(
      INVESTOR_CONFIDENCE_BASELINE
    );
  });

  it("lets a good mood offset a distrusted central bank but not lift it past the baseline", () => {
    expect(investorConfidenceTarget({ mood: 88, scrutiny: 70 })).toBe(INVESTOR_CONFIDENCE_BASELINE);
    expect(investorConfidenceTarget({ mood: 60, scrutiny: 100 })).toBe(
      INVESTOR_CONFIDENCE_BASELINE - 5
    );
  });

  it("is bounded in the worst case", () => {
    expect(investorConfidenceTarget({ mood: 0, scrutiny: 100 })).toBe(
      INVESTOR_CONFIDENCE_BASELINE - CONFIDENCE_MAX_MOOD_PENALTY
    );
  });
});
