import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  lawLeverTargets,
  NEUTRAL_LAW_LEVERS,
  type LawLevers,
} from "@/lib/resetLegislation/rules/lawLevers";
import {
  effectiveLboMaxDebtToEbitda,
  effectiveTakeoverPremiumRate,
  evaluateLeveragedBuyout,
  LBO_MAX_DEBT_TO_EBITDA,
  leveragedBuyoutDebtRoom,
} from "@/lib/corporations/rules/leveragedBuyout";
import { HOSTILE_TAKEOVER_PREMIUM_RATE } from "@/lib/corporations/corporateOwnershipConstants";
import {
  effectiveForeignInvestmentRule,
  foreignInvestmentRuleForLevel,
} from "@/lib/mechanicalLaws/rules";
import { assertForeignControlAllowed } from "@/lib/mechanicalLaws/guards";
import { assertMergerClearance } from "@/lib/corporations/mergerReview/gate";
import { resolveForeignBuildCapexMult } from "@/lib/turn/corporation/lawLeverLookups";
import { loadBuildCapexMultiplier } from "@/lib/corporations/commands/sectorOperations/capacityBuildBatchContext";
import {
  computeSoeEfficiencyBreakdown,
  computeSoeEfficiencyPenalty,
} from "@/lib/nationalization/soeEfficiency";
import { SOE_PENALTY_MAX, SOE_PENALTY_MIN } from "@/lib/nationalization/constants";
import {
  cappedRemittanceLocal,
  remitFraction,
  uncappedRemittanceLocal,
} from "@/lib/nationalization/ceoFinance";
import { processSoeRemittance } from "@/lib/nationalization/soeRemittance";
import { makeCorporation } from "@/lib/test-utils/factories";

function leversFor(familyId: string, choice: string): LawLevers {
  return lawLeverTargets({
    enacted: { [familyId]: choice },
    opening: { [familyId]: "center" },
  });
}

describe("L72 takeoverPremiumOffsetPp", () => {
  it("is byte-identical at neutral and shifts buyout premiums and LBO leverage caps in both directions", () => {
    const antiTakeover = leversFor("L72", "far_left");
    const openMa = leversFor("L72", "far_right");
    expect(antiTakeover.takeoverPremiumOffsetPp).toBeGreaterThan(0);
    expect(openMa.takeoverPremiumOffsetPp).toBeLessThan(0);

    expect(effectiveLboMaxDebtToEbitda()).toBe(LBO_MAX_DEBT_TO_EBITDA);
    expect(effectiveLboMaxDebtToEbitda(0)).toBe(LBO_MAX_DEBT_TO_EBITDA);
    expect(effectiveTakeoverPremiumRate(HOSTILE_TAKEOVER_PREMIUM_RATE)).toBe(
      HOSTILE_TAKEOVER_PREMIUM_RATE
    );
    expect(effectiveTakeoverPremiumRate(HOSTILE_TAKEOVER_PREMIUM_RATE, 0)).toBe(
      HOSTILE_TAKEOVER_PREMIUM_RATE
    );

    // Anti-takeover raises premium and tightens leverage ceiling; open M&A does the reverse.
    const antiPrem = effectiveTakeoverPremiumRate(
      HOSTILE_TAKEOVER_PREMIUM_RATE,
      antiTakeover.takeoverPremiumOffsetPp
    );
    const openPrem = effectiveTakeoverPremiumRate(
      HOSTILE_TAKEOVER_PREMIUM_RATE,
      openMa.takeoverPremiumOffsetPp
    );
    expect(antiPrem).toBeGreaterThan(HOSTILE_TAKEOVER_PREMIUM_RATE);
    expect(openPrem).toBeLessThan(HOSTILE_TAKEOVER_PREMIUM_RATE);

    expect(effectiveLboMaxDebtToEbitda(antiTakeover.takeoverPremiumOffsetPp)).toBeLessThan(
      LBO_MAX_DEBT_TO_EBITDA
    );
    expect(effectiveLboMaxDebtToEbitda(openMa.takeoverPremiumOffsetPp)).toBeGreaterThan(
      LBO_MAX_DEBT_TO_EBITDA
    );

    // Bounds hold for extreme inputs.
    expect(effectiveLboMaxDebtToEbitda(500)).toBe(3.0);
    expect(effectiveLboMaxDebtToEbitda(-500)).toBe(9.0);
    expect(effectiveTakeoverPremiumRate(0.25, -500)).toBe(0.1);
    expect(effectiveTakeoverPremiumRate(0.25, 500)).toBe(0.6);

    // Borderline 5.0x EBITDA buyout: approved at neutral (6x) & open M&A (8x), rejected under anti-takeover (3x).
    const baseDeal = {
      purchasePrice: 500,
      buyerEquityCash: 100,
      buyerAnnualEbitda: 40,
      targetAnnualEbitda: 40,
      existingBuyerDebt: 0,
      existingTargetDebt: 0,
      annualInterestRate: 0.05,
    };
    const neutralRes = evaluateLeveragedBuyout(baseDeal);
    expect(evaluateLeveragedBuyout({ ...baseDeal, takeoverPremiumOffsetPp: 0 })).toEqual(
      neutralRes
    );
    expect(neutralRes.approved).toBe(true);

    const antiRes = evaluateLeveragedBuyout({
      ...baseDeal,
      takeoverPremiumOffsetPp: antiTakeover.takeoverPremiumOffsetPp,
    });
    expect(antiRes.approved).toBe(false);
    expect(antiRes.rejectionReasons).toContain("leverage_cap_exceeded");

    // Highly leveraged 7.0x EBITDA buyout: rejected at neutral (6x), approved under open M&A (8x).
    const stretchedDeal = {
      ...baseDeal,
      purchasePrice: 700,
      buyerEquityCash: 140,
      annualInterestRate: 0.04,
    };
    expect(evaluateLeveragedBuyout(stretchedDeal).approved).toBe(false);
    const openRes = evaluateLeveragedBuyout({
      ...stretchedDeal,
      takeoverPremiumOffsetPp: openMa.takeoverPremiumOffsetPp,
    });
    expect(openRes.approved).toBe(true);
    expect(leveragedBuyoutDebtRoom(100, 0, openMa.takeoverPremiumOffsetPp)).toBeGreaterThan(
      leveragedBuyoutDebtRoom(100, 0, 0)
    );
  });
});

describe("L73 foreignOwnershipStrictness", () => {
  it("resolves effective foreign investment rules cleanly for strict, neutral, and open stances", () => {
    const strictShield = leversFor("L73", "far_left"); // +2
    const modestScreen = leversFor("L73", "center_left"); // +1
    const openCapital = leversFor("L73", "far_right"); // -2

    expect(strictShield.foreignOwnershipStrictness).toBe(2);
    expect(modestScreen.foreignOwnershipStrictness).toBe(1);
    expect(openCapital.foreignOwnershipStrictness).toBe(-2);

    // Neutral is byte-identical for all statutory levels 0..4.
    for (const lvl of [0, 1, 2, 3, 4] as const) {
      expect(effectiveForeignInvestmentRule(lvl, 0)).toEqual(foreignInvestmentRuleForLevel(lvl));
    }

    // Strictness +1 enforces 30% cap + screening even when statutory level is 0 (open).
    expect(effectiveForeignInvestmentRule(0, modestScreen.foreignOwnershipStrictness)).toEqual({
      kind: "cap",
      maxIndustrySharePct: 30,
    });
    // Strictness +2 tightens to 15% cap.
    expect(effectiveForeignInvestmentRule(0, strictShield.foreignOwnershipStrictness)).toEqual({
      kind: "cap",
      maxIndustrySharePct: 15,
    });
    // Strictness never loosens a stricter statutory cap (e.g. level 3 = 10%).
    expect(effectiveForeignInvestmentRule(3, strictShield.foreignOwnershipStrictness)).toEqual({
      kind: "cap",
      maxIndustrySharePct: 10,
    });

    // Strictness <= -1 waives routine screening/caps, EXCEPT statutory ban (level 4).
    expect(effectiveForeignInvestmentRule(1, openCapital.foreignOwnershipStrictness)).toEqual({
      kind: "open",
    });
    expect(effectiveForeignInvestmentRule(2, openCapital.foreignOwnershipStrictness)).toEqual({
      kind: "open",
    });
    expect(effectiveForeignInvestmentRule(4, openCapital.foreignOwnershipStrictness)).toEqual({
      kind: "ban",
    });
  });

  it("enforces caps and screening in assertForeignControlAllowed and assertMergerClearance", async () => {
    const mem = createInMemoryDb();
    const usBuyer = makeCorporation({ countryId: "US", totalShares: 1000, userId: undefined });
    const frTarget = makeCorporation({ countryId: "FR", totalShares: 1000, userId: undefined });
    mem.seed("corporations", [usBuyer as never, frTarget as never]);
    mem.seed("gameState", [{ _id: "current", currentYear: 2027, currentTurn: 100 }]);
    mem.seed("gameConfig", [{ _id: "default", marketSystemMode: "off" }]);
    const db = mem as unknown as Db;

    // Statutory level 0 (no statePolicy row => baseline 0).
    // Neutral: allowed on market and no foreign screening referral.
    expect(
      await assertForeignControlAllowed(db, usBuyer, frTarget, {
        viaMarket: true,
        foreignOwnershipStrictness: 0,
      })
    ).toBeNull();
    const neutralClearance = await assertMergerClearance(
      db,
      usBuyer,
      frTarget,
      "agreedAcquisition",
      100,
      0
    );
    expect(neutralClearance.ok).toBe(true);

    // Strictness +1: activates foreign merger screening, blocks market control, enforces 30% cap.
    const strictClearance = await assertMergerClearance(
      db,
      usBuyer,
      frTarget,
      "agreedAcquisition",
      100,
      1
    );
    expect(strictClearance.ok).toBe(false);
    if (!strictClearance.ok) {
      expect(strictClearance.review.reason).toBe("foreignScreening");
    }
    const viaMarketStrict = await assertForeignControlAllowed(db, usBuyer, frTarget, {
      viaMarket: true,
      foreignOwnershipStrictness: 1,
    });
    expect(viaMarketStrict?.status).toBe(400);
    expect(
      await assertForeignControlAllowed(db, usBuyer, frTarget, {
        foreignOwnershipStrictness: 1,
        addedShares: 300, // 30% allowed
      })
    ).toBeNull();
    const over30 = await assertForeignControlAllowed(db, usBuyer, frTarget, {
      foreignOwnershipStrictness: 1,
      addedShares: 310, // 31% > 30%
    });
    expect(over30?.status).toBe(400);
    expect(over30?.error).toContain("30%");

    // Strictness +2: tightens cap to 15%.
    const over15 = await assertForeignControlAllowed(db, usBuyer, frTarget, {
      foreignOwnershipStrictness: 2,
      addedShares: 160, // 16% > 15%
    });
    expect(over15?.status).toBe(400);
    expect(over15?.error).toContain("15%");

    // Open capital (-1) waives routine screening even if statutory Foreign Investment Act is level 1.
    const frTarget2 = makeCorporation({ countryId: "FR", totalShares: 1000, userId: undefined });
    mem.collection("corporations").docs.push(frTarget2 as never);
    mem.seed("statePolicies", [
      {
        _id: new ObjectId(),
        stateId: "FR_NATIONAL",
        legislationTypeId: "foreign_investment_act_fr",
        policyOptionIndex: 1,
      },
    ]);
    const waivedClearance = await assertMergerClearance(
      db,
      usBuyer,
      frTarget2,
      "agreedAcquisition",
      100,
      -1
    );
    expect(waivedClearance.ok).toBe(true);
  });

  it("applies +6%/-6% foreign investor build capex friction in loadBuildCapexMultiplier without touching domestic builders", async () => {
    const strict = leversFor("L73", "far_left");
    const open = leversFor("L73", "far_right");

    expect(resolveForeignBuildCapexMult(strict, false)).toBe(1);
    expect(resolveForeignBuildCapexMult(strict, undefined)).toBe(1);
    expect(resolveForeignBuildCapexMult(NEUTRAL_LAW_LEVERS, true)).toBe(1);
    expect(resolveForeignBuildCapexMult(strict, true)).toBeCloseTo(1.06, 6);
    expect(resolveForeignBuildCapexMult(open, true)).toBeCloseTo(0.94, 6);

    const memStrict = createInMemoryDb();
    memStrict.seed("federalBudget", [{ _id: "FR", countryId: "FR", lawLevers: strict }]);
    const domesticStrict = await loadBuildCapexMultiplier(
      memStrict as unknown as Db,
      "FR",
      "IDF",
      undefined,
      false
    );
    const foreignStrict = await loadBuildCapexMultiplier(
      memStrict as unknown as Db,
      "FR",
      "IDF",
      undefined,
      true
    );
    expect(domesticStrict).toBe(1);
    expect(foreignStrict).toBeCloseTo(1.06, 6);

    const memOpen = createInMemoryDb();
    memOpen.seed("federalBudget", [{ _id: "FR", countryId: "FR", lawLevers: open }]);
    const foreignOpen = await loadBuildCapexMultiplier(
      memOpen as unknown as Db,
      "FR",
      "IDF",
      undefined,
      true
    );
    expect(foreignOpen).toBeCloseTo(0.94, 6);
  });
});

describe("L74 soeEfficiencyPp", () => {
  it("shifts SOE efficiency breakdown/penalty on both stances and stays byte-identical at neutral", () => {
    const publicMandate = leversFor("L74", "far_left"); // -3
    const commercial = leversFor("L74", "far_right"); // +4
    expect(publicMandate.soeEfficiencyPp).toBeLessThan(0);
    expect(commercial.soeEfficiencyPp).toBeGreaterThan(0);

    const baseInput = {
      corruptionIndex: 40,
      governmentTransparency: 40,
      priceControlled: false,
      employmentGuaranteed: false,
    };
    const neutralBreakdown = computeSoeEfficiencyBreakdown(baseInput);
    expect(computeSoeEfficiencyBreakdown({ ...baseInput, lawSoeEfficiencyPp: 0 })).toEqual(
      neutralBreakdown
    );
    expect(neutralBreakdown.law).toBe(0);

    const commercialBreakdown = computeSoeEfficiencyBreakdown({
      ...baseInput,
      lawSoeEfficiencyPp: commercial.soeEfficiencyPp,
    });
    const mandateBreakdown = computeSoeEfficiencyBreakdown({
      ...baseInput,
      lawSoeEfficiencyPp: publicMandate.soeEfficiencyPp,
    });
    expect(commercialBreakdown.law).toBe(commercial.soeEfficiencyPp);
    expect(commercialBreakdown.total).toBeGreaterThan(neutralBreakdown.total);
    expect(mandateBreakdown.law).toBe(publicMandate.soeEfficiencyPp);
    expect(mandateBreakdown.total).toBeLessThan(neutralBreakdown.total);

    // Clean SOE stays capped at 0 (SOE_PENALTY_MIN) when neutral, but commercial discipline lifts up to +6.
    const clean = {
      corruptionIndex: 0,
      governmentTransparency: 100,
      priceControlled: false,
      employmentGuaranteed: false,
    };
    expect(computeSoeEfficiencyPenalty(clean)).toBe(SOE_PENALTY_MIN);
    expect(computeSoeEfficiencyPenalty({ ...clean, lawSoeEfficiencyPp: 0 })).toBe(SOE_PENALTY_MIN);
    expect(computeSoeEfficiencyPenalty({ ...clean, lawSoeEfficiencyPp: 4 })).toBe(4);
    expect(computeSoeEfficiencyPenalty({ ...clean, lawSoeEfficiencyPp: 12 })).toBe(6);

    // Extreme negative stays bounded at SOE_PENALTY_MAX (-25).
    expect(
      computeSoeEfficiencyPenalty({
        corruptionIndex: 100,
        governmentTransparency: 0,
        priceControlled: true,
        employmentGuaranteed: true,
        concentrationMultiplier: 3,
        lawSoeEfficiencyPp: -6,
      })
    ).toBe(SOE_PENALTY_MAX);
  });

  it("nudges SOE profit remittance up under commercial discipline and retains more cash under public-mandate law", async () => {
    const publicMandate = leversFor("L74", "far_left"); // -3
    const commercial = leversFor("L74", "far_right"); // +4

    // Neutral is byte-identical.
    expect(remitFraction(40, 0)).toBe(remitFraction(40));
    expect(cappedRemittanceLocal(1000, 40, 10_000, 0)).toBe(
      cappedRemittanceLocal(1000, 40, 10_000)
    );
    expect(uncappedRemittanceLocal(1000, 40, 0)).toBe(uncappedRemittanceLocal(1000, 40));

    // +5pp per +2pp efficiency: at +4pp -> +10pp remittance (0.60 -> 0.70); at -3pp -> -7.5pp (0.60 -> 0.525).
    expect(remitFraction(40, 2)).toBeCloseTo(0.65, 6);
    expect(remitFraction(40, commercial.soeEfficiencyPp)).toBeCloseTo(0.7, 6);
    expect(remitFraction(40, publicMandate.soeEfficiencyPp)).toBeCloseTo(0.525, 6);
    expect(cappedRemittanceLocal(1000, 40, 10_000, commercial.soeEfficiencyPp)).toBe(700);
    expect(cappedRemittanceLocal(1000, 40, 10_000, publicMandate.soeEfficiencyPp)).toBe(525);

    // End-to-end processSoeRemittance with lawLeversByCountry threads the lever cleanly.
    const runRemit = async (levers?: Partial<LawLevers>) => {
      const mem = createInMemoryDb();
      const corpId = new ObjectId();
      mem.seed("corporations", [
        {
          _id: corpId,
          name: "State Energy Corp",
          countryId: "US",
          countryOwnerId: "US",
          ownershipState: "stateOwned",
          liquidCurrencyCode: "USD",
          profitRetentionPercent: 40,
          liquidCapital: 100_000,
        },
      ]);
      mem.seed("centralBanks", [{ _id: "US", reserveBalance: 0 }]);
      mem.seed("gameConfig", [{ _id: "default", marketSystemMode: "off" }]);
      const realized = new Map([[corpId.toHexString(), 1000]]);
      const leversMap = levers ? new Map([["US", levers]]) : undefined;
      const res = await processSoeRemittance(
        mem as unknown as Db,
        new Date("2027-01-01T00:00:00Z"),
        undefined,
        realized,
        leversMap
      );
      return res.perCorp[0]?.amountLocal ?? 0;
    };

    const neutralAmt = await runRemit(NEUTRAL_LAW_LEVERS);
    const commercialAmt = await runRemit(commercial);
    const mandateAmt = await runRemit(publicMandate);
    expect(neutralAmt).toBe(600);
    expect(commercialAmt).toBe(700);
    expect(mandateAmt).toBe(525);
  });
});
