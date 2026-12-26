import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXIT_TERMS,
  computeExitFiscalPreview,
  negotiationConsentModifier,
  validateExitTerms,
} from "./exitNegotiation";

describe("exitNegotiation rules", () => {
  it("validates bounds strictly without coercion", () => {
    expect(validateExitTerms(DEFAULT_EXIT_TERMS).ok).toBe(true);
    expect(validateExitTerms({ ...DEFAULT_EXIT_TERMS, debtSharePct: 250 }).ok).toBe(false);
    expect(validateExitTerms({ ...DEFAULT_EXIT_TERMS, treasuryAssetSplitPct: -5 }).ok).toBe(false);
  });

  it("conserves parent and successor debt and cash in previews", () => {
    const preview = computeExitFiscalPreview({
      terms: { ...DEFAULT_EXIT_TERMS, debtSharePct: 120, treasuryAssetSplitPct: 80 },
      parentDebtPrincipal: 1000000,
      parentTreasuryCash: 200000,
      regionGdpShare: 0.1,
    });
    expect(preview.successorDebt + preview.parentDebtRemaining).toBe(1000000);
    expect(preview.successorCash + preview.parentCashRemaining).toBe(200000);
    expect(preview.successorDebt).toBe(120000);
    expect(preview.successorCash).toBe(16000);
  });

  it("rewards balanced terms and penalizes lopsided splits in consent voting", () => {
    expect(negotiationConsentModifier(DEFAULT_EXIT_TERMS)).toBeGreaterThan(0);
    expect(
      negotiationConsentModifier({
        ...DEFAULT_EXIT_TERMS,
        debtSharePct: 0,
        treasuryAssetSplitPct: 150,
        tradeRegime: "standard_border",
        militaryBaseLease: "evacuate",
      })
    ).toBeLessThan(0);
  });
});
