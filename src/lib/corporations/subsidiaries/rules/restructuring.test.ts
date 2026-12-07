import { describe, expect, it } from "vitest";
import {
  GROUP_ADVISORY_MARKET_SHARE,
  GROUP_MERGE_BANK_EXTRA_TURNS,
  GROUP_MERGE_BASE_FEE_ANCHOR,
  GROUP_MERGE_BASE_TURNS,
  GROUP_MERGE_BANK_FEE_ANCHOR,
  GROUP_MERGE_MARGIN_PENALTY,
  GROUP_TRANSFER_BASE_TURNS,
  GROUP_TRANSFER_LARGE_BATCH_TURNS,
  GROUP_TRANSFER_MARGIN_PENALTY,
  computeAdvisoryFeeSplit,
  computeStockForStockCapTable,
  groupRestructuringMarginPenalty,
  quoteGroupMerge,
  quoteGroupSectorTransfer,
  quoteSubsidiaryFocusChange,
} from "./restructuring";

describe("subsidiary group restructuring rules", () => {
  it("splits restructuring fees 80/20 into financial_services advisory and regulatory filing", () => {
    const split = computeAdvisoryFeeSplit(10_000_000, 20);
    expect(split.advisoryAnchor).toBe(Math.round(10_000_000 * GROUP_ADVISORY_MARKET_SHARE));
    expect(split.regulatoryAnchor).toBe(2_000_000);
    expect(split.advisoryAnchor + split.regulatoryAnchor).toBe(split.totalFeeAnchor);
    expect(split.advisoryPerTurnAnchor).toBe(400_000);
  });

  it("quotes a stock-for-stock two-bank merger with pro-forma control above 50%", () => {
    const q = quoteGroupMerge({
      fromValuationAnchor: 420_000_000,
      toValuationAnchor: 310_000_000,
      fromOwnershipPct: 55.2,
      toOwnershipPct: 100,
      toIsParent: false,
      takePrivate: false,
      requestedDealMode: "stock",
      fromHasActiveBank: true,
      toHasActiveBank: true,
      fromBankCurrency: "USD",
      toBankCurrency: "USD",
    });
    expect(q.twoBanks).toBe(true);
    expect(q.currencyConflict).toBe(false);
    expect(q.turns).toBe(GROUP_MERGE_BASE_TURNS + GROUP_MERGE_BANK_EXTRA_TURNS);
    expect(q.effectiveMode).toBe("stock");
    expect(q.buyoutCostAnchor).toBe(0);
    expect(q.integrationFeeAnchor).toBe(
      GROUP_MERGE_BASE_FEE_ANCHOR + Math.round(420_000_000 * 0.05) + GROUP_MERGE_BANK_FEE_ANCHOR
    );
    expect(q.resultingOwnershipPct).toBeCloseTo(74.22, 1);
  });

  it("forces cash buyout with +10% premium when merging into the parent or going private", () => {
    const q = quoteGroupMerge({
      fromValuationAnchor: 400_000_000,
      toValuationAnchor: 20_000_000_000,
      fromOwnershipPct: 55,
      toOwnershipPct: 100,
      toIsParent: true,
      takePrivate: true,
      requestedDealMode: "stock",
      fromHasActiveBank: false,
      toHasActiveBank: false,
    });
    expect(q.stockAllowed).toBe(false);
    expect(q.effectiveMode).toBe("cash");
    expect(q.buyoutCostAnchor).toBe(Math.round(400_000_000 * 0.45 * 1.1));
    expect(q.resultingOwnershipPct).toBe(100);
  });

  it("flags cross-currency active bank merges as currencyConflict", () => {
    const q = quoteGroupMerge({
      fromValuationAnchor: 100_000_000,
      toValuationAnchor: 100_000_000,
      fromOwnershipPct: 100,
      toOwnershipPct: 100,
      toIsParent: false,
      takePrivate: false,
      requestedDealMode: "cash",
      fromHasActiveBank: true,
      toHasActiveBank: true,
      fromBankCurrency: "EUR",
      toBankCurrency: "USD",
    });
    expect(q.twoBanks).toBe(true);
    expect(q.currencyConflict).toBe(true);
  });

  it("computes exact integer stock-for-stock cap tables preserving totalShares invariant", () => {
    const res = computeStockForStockCapTable({
      toTotalShares: 10_000,
      toPublicFloat: 0,
      toHolders: [{ key: "corp:parent", shares: 10_000 }],
      toValuationAnchor: 310_000_000,
      fromTotalShares: 10_000,
      fromPublicFloat: 2_000,
      fromHolders: [
        { key: "corp:parent", shares: 5_520 },
        { key: "char:alice", shares: 2_480 },
      ],
      fromValuationAnchor: 420_000_000,
      parentHolderKey: "corp:parent",
    });
    const sumHolders = res.holders.reduce((s, h) => s + h.shares, 0);
    expect(sumHolders + res.publicFloat).toBe(res.totalShares);
    expect(res.parentVotingPct).toBeCloseTo(74.22, 1);
    expect(res.publicFloat).toBeGreaterThan(0);
    expect(res.holders.find((h) => h.key === "char:alice")?.shares).toBeGreaterThan(0);
  });

  it("quotes timed sector transfers and focus switches accurately", () => {
    const small = quoteGroupSectorTransfer(3);
    expect(small.turns).toBe(GROUP_TRANSFER_BASE_TURNS);
    expect(small.feeAnchor).toBe(500_000 + 3 * 150_000);
    const large = quoteGroupSectorTransfer(6);
    expect(large.turns).toBe(GROUP_TRANSFER_LARGE_BATCH_TURNS);

    const focus = quoteSubsidiaryFocusChange({
      currentPrimary: "financial",
      currentSecondary: null,
      nextPrimary: "technology",
      nextSecondary: "media",
    });
    expect(focus.feeAnchor).toBe(2_000_000);
    expect(focus.advisory.advisoryAnchor).toBe(1_600_000);
    expect(focus.advisory.regulatoryAnchor).toBe(400_000);
  });

  it("returns active restructuring margin penalties only before their end turn", () => {
    expect(groupRestructuringMarginPenalty({ mergeUntilTurn: 50 }, 49)).toBe(
      GROUP_MERGE_MARGIN_PENALTY
    );
    expect(groupRestructuringMarginPenalty({ mergeUntilTurn: 50 }, 50)).toBe(0);
    expect(groupRestructuringMarginPenalty({ transferUntilTurn: 45 }, 44)).toBe(
      GROUP_TRANSFER_MARGIN_PENALTY
    );
  });
});
