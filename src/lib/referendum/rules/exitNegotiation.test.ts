import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXIT_TERMS,
  automatedExitReply,
  baseLeasePayment,
  exitSplitWeights,
  exitTermsScore,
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

describe("exit terms take effect separately", () => {
  it("keeps the economy on its GDP share while debt and cash follow the deal", () => {
    const weights = exitSplitWeights(0.2, {
      ...DEFAULT_EXIT_TERMS,
      debtSharePct: 50,
      treasuryAssetSplitPct: 150,
    });
    expect(weights.economy).toBe(0.2);
    expect(weights.debt).toBeCloseTo(0.1);
    expect(weights.cash).toBeCloseTo(0.3);
    expect(exitSplitWeights(0.2)).toEqual({ economy: 0.2, debt: 0.2, cash: 0.2 });
  });

  it("pays base rent only under a lease and never beyond the cash on hand", () => {
    const args = { parentDefenseLine: 1000, gdpShare: 0.2, parentCash: 500 };
    expect(baseLeasePayment({ ...args, terms: DEFAULT_EXIT_TERMS })).toBe(50);
    expect(baseLeasePayment({ ...args, parentCash: 10, terms: DEFAULT_EXIT_TERMS })).toBe(10);
    expect(baseLeasePayment({ ...args, parentCash: -10, terms: DEFAULT_EXIT_TERMS })).toBe(0);
    expect(
      baseLeasePayment({ ...args, terms: { ...DEFAULT_EXIT_TERMS, militaryBaseLease: "evacuate" } })
    ).toBe(0);
  });
});

describe("automated governments", () => {
  it("accept fair terms and counter lopsided ones", () => {
    expect(automatedExitReply("national", DEFAULT_EXIT_TERMS, 1).action).toBe("accept");
    expect(automatedExitReply("regional", DEFAULT_EXIT_TERMS, 1).action).toBe("accept");
    const greedy = { ...DEFAULT_EXIT_TERMS, debtSharePct: 0, treasuryAssetSplitPct: 150 };
    const reply = automatedExitReply("national", greedy, 1);
    expect(reply.action).toBe("counter");
    if (reply.action === "counter") {
      expect(validateExitTerms(reply.terms).ok).toBe(true);
      expect(exitTermsScore("national", reply.terms)).toBeGreaterThan(
        exitTermsScore("national", greedy)
      );
    }
  });
});
