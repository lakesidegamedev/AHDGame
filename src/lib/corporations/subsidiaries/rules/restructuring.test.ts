import { describe, expect, it } from "vitest";
import {
  GROUP_ADVISORY_MARKET_SHARE,
  GROUP_MERGE_BANK_EXTRA_TURNS,
  GROUP_MERGE_BASE_FEE_ANCHOR,
  GROUP_MERGE_BASE_TURNS,
  GROUP_MERGE_BANK_FEE_ANCHOR,
  GROUP_MERGE_COOLDOWN_TURNS,
  GROUP_MERGE_MARGIN_PENALTY,
  GROUP_MERGE_MIN_TURNS,
  GROUP_TRANSFER_BASE_TURNS,
  GROUP_TRANSFER_LARGE_BATCH_TURNS,
  GROUP_TRANSFER_MARGIN_PENALTY,
  activeAdvisorySpendPerTurn,
  checkGroupMergeCooldown,
  computeAdvisoryCancellation,
  computeAdvisoryFeeSplit,
  computeMergeSpeedupDeltaAnchor,
  computeMergeSpeedupFeeAnchor,
  computeStockForStockCapTable,
  groupRestructuringMarginPenalty,
  quoteGroupMerge,
  quoteGroupMergeExpedite,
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

  it("enforces the 48-turn merger cooldown on both fromCorp and toCorp", () => {
    expect(GROUP_MERGE_COOLDOWN_TURNS).toBe(48);

    const fromBlocked = checkGroupMergeCooldown({
      fromName: "PetroChina",
      fromLastMergeTurn: 500,
      toName: "Parent Corp",
      toLastMergeTurn: null,
      currentTurn: 547,
    });
    expect(fromBlocked.blocked).toBe(true);
    expect(fromBlocked.fromLeft).toBe(1);
    expect(fromBlocked.reason).toContain("PetroChina");

    const toBlocked = checkGroupMergeCooldown({
      fromName: "Sub A",
      fromLastMergeTurn: null,
      toName: "Sub B",
      toLastMergeTurn: 500,
      currentTurn: 510,
    });
    expect(toBlocked.blocked).toBe(true);
    expect(toBlocked.toLeft).toBe(38);
    expect(toBlocked.reason).toContain("Sub B");

    const cleared = checkGroupMergeCooldown({
      fromName: "PetroChina",
      fromLastMergeTurn: 500,
      toName: "Sub B",
      toLastMergeTurn: 500,
      currentTurn: 548,
    });
    expect(cleared.blocked).toBe(false);
    expect(cleared.reason).toBeNull();
  });

  it("prices merger speedups with strictly convex non-linear cost down to the 12-turn floor", () => {
    expect(GROUP_MERGE_MIN_TURNS).toBe(12);
    const baseFee = 10_000_000;

    // Marginal cost of every additional turn cut must strictly increase (24t -> 12t).
    let prevFee = 0;
    let prevMarginal = 0;
    for (let target = 23; target >= 12; target--) {
      const fee = computeMergeSpeedupFeeAnchor(baseFee, 24, target);
      const marginal = fee - prevFee;
      expect(marginal).toBeGreaterThan(prevMarginal);
      prevFee = fee;
      prevMarginal = marginal;
    }
    // Doubling speed (24 -> 12) adds 3x base fee (4x total).
    expect(computeMergeSpeedupFeeAnchor(baseFee, 24, 12)).toBe(30_000_000);
    // Clamps below 12 turns to the 12-turn floor.
    expect(computeMergeSpeedupFeeAnchor(baseFee, 24, 4)).toBe(30_000_000);
    // Path independence: stepping 24 -> 18 -> 12 equals 24 -> 12 upfront.
    const step1 = computeMergeSpeedupDeltaAnchor(baseFee, 24, 24, 18);
    const step2 = computeMergeSpeedupDeltaAnchor(baseFee, 24, 18, 12);
    expect(step1 + step2).toBe(computeMergeSpeedupFeeAnchor(baseFee, 24, 12));

    // Reconciles 100% of speedup surcharge into financial_services advisory spend.
    const q = quoteGroupMerge({
      fromValuationAnchor: 150_000_000,
      toValuationAnchor: 200_000_000,
      fromOwnershipPct: 60,
      toOwnershipPct: 100,
      toIsParent: true,
      takePrivate: true,
      requestedDealMode: "cash",
      fromHasActiveBank: false,
      toHasActiveBank: false,
      targetTurns: 12,
    });
    expect(q.turns).toBe(12);
    expect(q.expediteTurns).toBe(12);
    expect(q.speedupFeeAnchor).toBe(q.integrationFeeAnchor * 3);
    expect(q.advisory.regulatoryAnchor).toBe(Math.round(q.integrationFeeAnchor * 0.2));
    expect(q.advisory.advisoryAnchor + q.advisory.regulatoryAnchor).toBe(
      q.integrationFeeAnchor + q.speedupFeeAnchor
    );
    expect(q.integrationFeeAnchor + q.speedupFeeAnchor + q.buyoutCostAnchor).toBe(
      q.totalUpfrontAnchor
    );
  });

  it("conserves money across mid-merger speedup and cancellation refunds", () => {
    const baseFee = 10_000_000;
    const baseAdvisory = 8_000_000;
    // Started at turn 500 for 24t -> runs turns 501..524.
    const initialSchedule = [{ startTurn: 501, endTurn: 524, perTurnAnchor: baseAdvisory / 24 }];
    expect(activeAdvisorySpendPerTurn(initialSchedule, 500)).toBeCloseTo(baseAdvisory / 24, 4);

    // Cancel immediately on turn 500 (0 turns elapsed): full advisory refunded.
    const immediateCancel = computeAdvisoryCancellation(initialSchedule, 500, 500);
    expect(immediateCancel.elapsedTurns).toBe(0);
    expect(immediateCancel.unspentTurns).toBe(24);
    expect(immediateCancel.refundAnchor).toBe(baseAdvisory);

    // Advance 6 turns (501..506 delivered), then speed up 24t -> 12t (endsTurn 512).
    const beforeExpedite = computeAdvisoryCancellation(initialSchedule, 500, 506);
    const expedite = quoteGroupMergeExpedite({
      startedTurn: 500,
      currentEndsTurn: 524,
      baseTurns: 24,
      baseIntegrationFeeAnchor: baseFee,
      currentTurn: 506,
      existingSchedules: initialSchedule,
      requestedEndsTurn: 512,
    });
    expect(expedite.canExpedite).toBe(true);
    expect(expedite.nextEndsTurn).toBe(512);
    expect(expedite.turnsSaved).toBe(12);
    expect(expedite.extraAdvisoryAnchor).toBe(30_000_000);
    expect(beforeExpedite.deliveredAnchor + expedite.newRemainingAdvisoryAnchor).toBe(
      baseAdvisory + expedite.extraAdvisoryAnchor
    );

    // Run 2 more turns (507..508), then cancel on turn 508.
    const repacked = [{ startTurn: 507, endTurn: 512, perTurnAnchor: expedite.newPerTurnAnchor }];
    const laterCancel = computeAdvisoryCancellation(repacked, 500, 508);
    expect(laterCancel.elapsedTurns).toBe(2);
    expect(laterCancel.unspentTurns).toBe(4);
    expect(
      Math.abs(
        beforeExpedite.deliveredAnchor +
          laterCancel.deliveredAnchor +
          laterCancel.refundAnchor -
          (baseAdvisory + expedite.extraAdvisoryAnchor)
      )
    ).toBeLessThanOrEqual(1);

    // At the 12-turn floor, no further speedup is allowed.
    const atFloor = quoteGroupMergeExpedite({
      startedTurn: 500,
      currentEndsTurn: 512,
      baseTurns: 24,
      baseIntegrationFeeAnchor: baseFee,
      currentTurn: 508,
      existingSchedules: repacked,
      requestedEndsTurn: 510,
    });
    expect(atFloor.canExpedite).toBe(false);
  });

  it("rolls subsidiary bond payoff into totalUpfrontAnchor without inflating advisory fees", () => {
    const q = quoteGroupMerge({
      fromValuationAnchor: 150_000_000,
      toValuationAnchor: 1_000_000_000,
      fromOwnershipPct: 100,
      toOwnershipPct: 100,
      toIsParent: true,
      takePrivate: true,
      requestedDealMode: "cash",
      fromHasActiveBank: false,
      toHasActiveBank: false,
      fromBondPayoffAnchor: 81_000,
    });
    expect(q.integrationFeeAnchor).toBe(10_000_000);
    expect(q.bondPayoffAnchor).toBe(81_000);
    expect(q.advisory.totalFeeAnchor).toBe(10_000_000);
    expect(q.totalUpfrontAnchor).toBe(
      q.integrationFeeAnchor + q.speedupFeeAnchor + q.buyoutCostAnchor + q.bondPayoffAnchor
    );
    expect(q.totalUpfrontAnchor).toBe(10_081_000);
  });
});
