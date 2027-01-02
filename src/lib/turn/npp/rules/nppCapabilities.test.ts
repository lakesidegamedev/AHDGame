import { describe, expect, it } from "vitest";
import { ceoCompetenceProfile } from "@/lib/corporations/rules/ceoCompetence";
import {
  decideNppSectorPricing,
  NPP_CLEAR_HOLD_TURNS,
  NPP_FIRM_HOLD_TURNS,
  type NppSectorPricingInput,
} from "./nppPricingPolicy";
import {
  NPP_LISTING_ABANDON_TURNS,
  buildNppLastDecision,
  computeNppLogisticsBudget,
  decideNppSectorExit,
} from "./nppOperationalDecisions";
import { pickNppBondLiquidation } from "./nppTreasuryLiquidation";
import {
  selectNppListedSectorPurchase,
  selectNppOrdinaryBondIssue,
  selectNppShareBuyback,
  selectNppShareIssuance,
  selectNppWorkingCapitalLoan,
} from "./nppCapitalActions";

describe("ceoCompetenceProfile", () => {
  it("scales smoothly from level 1 to level 10 and clamps out-of-range inputs", () => {
    const l1 = ceoCompetenceProfile(1);
    const l6 = ceoCompetenceProfile(6);
    const l10 = ceoCompetenceProfile(10);
    expect(l1.skillFactor).toBe(0);
    expect(l10.skillFactor).toBe(1);
    expect(l10.pricingStepScale).toBeGreaterThan(l1.pricingStepScale);
    expect(l6.logisticsHeadroomTarget).toBe(1);
    expect(l1.logisticsHeadroomTarget).toBe(0);
    expect(l10.mnaMaxReplacementRatio).toBeGreaterThan(l1.mnaMaxReplacementRatio);
    expect(l1.reinvestDisciplineMult).toBeGreaterThanOrEqual(1);
    expect(l10.reinvestDisciplineMult).toBeGreaterThan(l1.reinvestDisciplineMult);
    expect(ceoCompetenceProfile(undefined).level).toBe(1);
    expect(ceoCompetenceProfile(99).level).toBe(10);
  });
});

describe("decideNppSectorPricing", () => {
  const healthy: NppSectorPricingInput = {
    sectorType: "manufacturing",
    mothballed: false,
    currentPosture: 0,
    soldShare: 0.9,
    outputShortageScore: 1,
    inputPressure: 1,
    marginPct: 12,
    pricingStepScale: 1,
  };
  const decide = (input: Partial<NppSectorPricingInput>) =>
    decideNppSectorPricing({ ...healthy, ...input });

  it("leaves a healthy site alone", () => {
    expect(decide({}).changed).toBe(false);
  });

  it("starts from the price the market already gives an unset site", () => {
    const shortage = decide({
      currentPosture: undefined,
      effectivePosture: 0.1,
      soldShare: 1,
      outputShortageScore: 1.3,
      pricingStepScale: 0.5,
    });
    expect(shortage).toMatchObject({ postureChanged: true, posture: 0.11 });
    const held = decide({ currentPosture: undefined, effectivePosture: 0.1, soldShare: 0.96 });
    expect(held.changed).toBe(false);
  });

  it("drops its lowest price and steps the target down when goods go unsold", () => {
    expect(decide({ currentPosture: 0.04, currentFloorMarkup: 0, soldShare: 0.55 })).toMatchObject({
      posture: 0.02,
      floorMarkup: undefined,
      changed: true,
    });
  });

  it("steps the target up when sold out into a shortage", () => {
    expect(decide({ soldShare: 0.99, outputShortageScore: 1.35 }).posture).toBe(0.02);
  });

  it("stops selling below cost when dear inputs squeeze the margin and demand holds", () => {
    const squeezed = decide({ inputPressure: 1.3, marginPct: 1.5 });
    expect(squeezed).toMatchObject({ floorMarkup: 0, postureChanged: false, changed: true });
    const losing = decide({ currentFloorMarkup: 0, inputPressure: 1.35, marginPct: -4 });
    expect(losing).toMatchObject({ floorMarkup: 0, posture: 0.02 });
    const eased = decide({ currentFloorMarkup: 0 });
    expect(eased).toMatchObject({ floorMarkup: undefined, changed: true });
  });

  it("clears stock in a glut and holds firm in a shortage, then returns to the usual rule", () => {
    expect(decide({ soldShare: 0.3 }).holdTurns).toBe(NPP_CLEAR_HOLD_TURNS);
    expect(decide({ soldShare: 1, outputShortageScore: 1.3 }).holdTurns).toBe(NPP_FIRM_HOLD_TURNS);
    const recovering = { currentHoldTurns: NPP_CLEAR_HOLD_TURNS };
    expect(decide({ ...recovering, soldShare: 0.6 }).holdTurns).toBe(NPP_CLEAR_HOLD_TURNS);
    expect(decide({ ...recovering, soldShare: 0.8 }).holdTurns).toBeUndefined();
  });

  it("pays extra for inputs only while it sells everything at a good margin", () => {
    const short = { shortOfInputs: true, soldShare: 1 };
    expect(decide(short).inputBuying).toBe("extra");
    expect(decide({ ...short, marginPct: 4 }).inputBuying).toBeUndefined();
    expect(decide({ currentInputBuying: "extra", soldShare: 0.9 }).inputBuying).toBe("extra");
    expect(decide({ currentInputBuying: "extra", marginPct: 2 }).inputBuying).toBeUndefined();
  });

  it("holds the input bill down when dear inputs go into goods nobody buys", () => {
    const losing = { marginPct: -20, inputPressure: 1.3, soldShare: 0.5 };
    expect(decide(losing).inputBuying).toBe("careful");
    expect(decide({ ...losing, groupSupplyTarget: true }).inputBuying).toBeUndefined();
  });

  it("skips retail and mothballed sectors", () => {
    expect(decide({ sectorType: "retail", soldShare: 0.3 }).changed).toBe(false);
    expect(decide({ mothballed: true, soldShare: 0.3 }).changed).toBe(false);
  });
});

describe("nppOperationalDecisions", () => {
  it("lists losing plant-bearing private sectors before deleting after timeout", () => {
    const first = decideNppSectorExit({
      plantsEnabled: true,
      isStateOwned: false,
      capitalStock: 500,
      capacityBookAnchor: 1_000_000,
      alreadyListed: false,
      currentTurn: 100,
    });
    expect(first).toEqual({ action: "list", priceAnchor: 650_000, npvAnchor: 1_000_000 });

    const waiting = decideNppSectorExit({
      plantsEnabled: true,
      isStateOwned: false,
      capitalStock: 500,
      capacityBookAnchor: 1_000_000,
      alreadyListed: true,
      listedTurn: 100,
      currentTurn: 100 + NPP_LISTING_ABANDON_TURNS - 1,
    });
    expect(waiting).toEqual({ action: "wait" });

    const expired = decideNppSectorExit({
      plantsEnabled: true,
      isStateOwned: false,
      capitalStock: 500,
      capacityBookAnchor: 1_000_000,
      alreadyListed: true,
      listedTurn: 100,
      currentTurn: 100 + NPP_LISTING_ABANDON_TURNS,
    });
    expect(expired).toEqual({ action: "delete" });
  });

  it("boosts logistics budget when site-capped and trims when far over-provisioned", () => {
    const capped = computeNppLogisticsBudget({
      budgetRevenue: 1_000_000,
      baseLogisticsPct: 0.03,
      isProfitable: true,
      isCashCrisis: false,
      allowExpansion: true,
      effectiveSectors: 5,
      logisticsSupportedSectors: 5,
      headroomTarget: 0,
      marginPct: 25,
    });
    const normal = computeNppLogisticsBudget({
      budgetRevenue: 1_000_000,
      baseLogisticsPct: 0.03,
      isProfitable: true,
      isCashCrisis: false,
      allowExpansion: true,
      effectiveSectors: 2,
      logisticsSupportedSectors: 4,
      headroomTarget: 0,
      marginPct: 25,
    });
    const baseThresholdNormal = computeNppLogisticsBudget({
      budgetRevenue: 1_000_000,
      baseLogisticsPct: 0.03,
      isProfitable: true,
      isCashCrisis: false,
      allowExpansion: true,
      effectiveSectors: 2,
      logisticsSupportedSectors: 15,
      headroomTarget: 0,
      marginPct: 25,
    });
    const bloated = computeNppLogisticsBudget({
      budgetRevenue: 1_000_000,
      baseLogisticsPct: 0.03,
      isProfitable: true,
      isCashCrisis: false,
      allowExpansion: true,
      effectiveSectors: 2,
      logisticsSupportedSectors: 22,
      headroomTarget: 0,
      marginPct: 25,
    });
    expect(capped).toBeGreaterThan(normal);
    expect(baseThresholdNormal).toBe(normal);
    expect(bloated).toBeLessThan(normal);
  });

  it("builds concise decision summaries without em or en dashes", () => {
    const d = buildNppLastDecision({
      turn: 50,
      strategy: "expand",
      passive: false,
      foundedCount: 1,
      reinvestedCount: 2,
      listedCount: 0,
      divestedCount: 0,
      pricingAdjustments: 1,
      entryReason: "no_enterable_market",
      isCashCrisis: false,
      debtDominant: false,
      corpMargin: 22,
      groupMandateActive: false,
      allowInvestment: true,
    });
    expect(d.summary).toContain("Founded 1 site");
    expect(d.summary).toContain("Expanded 2 sites");
    expect(d.summary).not.toMatch(/[—–]/);
    expect(d.constraint).toBeUndefined();
    expect(d.reason).toBeUndefined();
  });

  it("omits secondary founding-gate constraints when existing sites were expanded", () => {
    const d = buildNppLastDecision({
      turn: 663,
      strategy: "expand",
      passive: false,
      foundedCount: 0,
      reinvestedCount: 4,
      listedCount: 0,
      divestedCount: 0,
      pricingAdjustments: 6,
      entryReason: "strategy_disallowed",
      isCashCrisis: false,
      debtDominant: false,
      corpMargin: 21,
      groupMandateActive: true,
      allowInvestment: true,
    });
    expect(d.summary).toBe("Expanded 4 sites, Adjusted pricing on 6 sites");
    expect(d.constraint).toBeUndefined();
    expect(d.reason).toBeUndefined();
  });

  it("maps real NppMarketEntryReason codes to specific labels when capacity is held", () => {
    const cases: Array<[string, string]> = [
      ["no_enterable_market", "No open market to enter"],
      ["strategy_disallowed", "Strategy holding new market entry"],
      ["logistics_capacity", "Waiting on logistics capacity"],
      ["margin_below_floor", "Margin below expansion threshold"],
      ["glutted_market", "Holding entry in oversupplied market"],
      ["cohort_ineligible", "Waiting for scheduled expansion window"],
      ["state_controlled", "Target markets are state-controlled"],
      ["inputs_unavailable", "Waiting on upstream input supply"],
      ["retail_paused", "Retail expansion currently paused"],
      ["entry_cap", "Reached per-turn market entry limit"],
    ];
    for (const [entryReason, expected] of cases) {
      const d = buildNppLastDecision({
        turn: 664,
        strategy: "expand",
        passive: false,
        foundedCount: 0,
        reinvestedCount: 0,
        listedCount: 0,
        divestedCount: 0,
        pricingAdjustments: 0,
        entryReason,
        isCashCrisis: false,
        debtDominant: false,
        corpMargin: 18,
        groupMandateActive: false,
        allowInvestment: true,
      });
      expect(d.constraint).toBe(entryReason);
      expect(d.reason).toBe(expected);
      expect(d.summary).toBe(`Held capacity: ${expected}`);
      expect(d.summary).not.toMatch(/[—–]/);
    }
  });
});

describe("pickNppBondLiquidation", () => {
  it("sells lowest-yield bonds first to restore target cash within pool liquidity", () => {
    const picks = pickNppBondLiquidation({
      cashLocal: 100_000,
      targetCashLocal: 500_000,
      currencyCode: "USD",
      poolCashLocal: 1_000_000,
      holdings: [
        { bondId: "high", currencyCode: "USD", heldUnits: 500, couponRate: 10, marketPrice: 1 },
        { bondId: "low", currencyCode: "USD", heldUnits: 200, couponRate: 3, marketPrice: 1 },
        { bondId: "fx", currencyCode: "EUR", heldUnits: 500, couponRate: 1, marketPrice: 1 },
      ],
    });
    expect(picks.length).toBe(2);
    expect(picks[0]!.bondId).toBe("low");
    expect(picks[0]!.units).toBe(200);
    expect(picks[1]!.bondId).toBe("high");
    expect(picks[1]!.units).toBe(200);
  });
});

describe("nppCapitalActions", () => {
  it("sizes working-capital loans for profitable cash-squeezed corps only", () => {
    const plan = selectNppWorkingCapitalLoan({
      borrowAllowed: true,
      isStateOwned: false,
      passive: false,
      distressed: false,
      cashLocal: 200_000,
      cashFloorLocal: 500_000,
      trailingProfitPerTurnLocal: 150_000,
      existingDebtServicePerTurnLocal: 10_000,
    });
    expect(plan).toEqual({ principalLocal: 500_000, termTurns: 24 });
    expect(
      selectNppWorkingCapitalLoan({
        borrowAllowed: false,
        isStateOwned: false,
        passive: false,
        distressed: false,
        cashLocal: 200_000,
        cashFloorLocal: 500_000,
        trailingProfitPerTurnLocal: 150_000,
        existingDebtServicePerTurnLocal: 0,
      })
    ).toBeNull();
  });

  it("issues ordinary bonds only for healthy low-leverage expanding corps", () => {
    const plan = selectNppOrdinaryBondIssue({
      borrowAllowed: true,
      allowInvestment: true,
      isStateOwned: false,
      passive: false,
      distressed: false,
      strategy: "expand",
      marginPct: 18,
      cashLocal: 400_000,
      cashFloorLocal: 500_000,
      totalEquityLocal: 10_000_000,
      existingDebtLocal: 0,
      availableBondCapacityLocal: 5_000_000,
      poolCashLocal: 20_000_000,
      cooldownClear: true,
    });
    expect(plan).not.toBeNull();
    expect(plan!.amountLocal).toBeGreaterThanOrEqual(10_000);
  });

  it("picks discounted home-country listed sectors and skips same-group sellers", () => {
    const pick = selectNppListedSectorPurchase({
      buyerCorpId: "buyer",
      buyerRootId: "rootA",
      buyerCountryId: "US",
      primaryType: "manufacturing",
      secondaryType: null,
      primaryIndustryOnly: false,
      allowedRegions: null,
      allowedSectorTypes: null,
      allowedCountryIds: null,
      equityAllowed: true,
      foundAllowed: true,
      allowInvestment: true,
      isStateOwned: false,
      passive: false,
      cashAboveFloorAnchor: 5_000_000,
      hasLogisticsSlot: true,
      maxReplacementRatio: 0.8,
      existingBuckets: new Set(),
      listings: [
        {
          sectorId: "same-group",
          sellerCorpId: "sister",
          sellerRootId: "rootA",
          stateId: "NY",
          countryId: "US",
          sectorType: "manufacturing",
          priceAnchor: 500_000,
          bookValueAnchor: 1_000_000,
          capitalStock: 200,
          profitMargin: 15,
        },
        {
          sectorId: "foreign",
          sellerCorpId: "eu",
          stateId: "BY",
          countryId: "DE",
          sectorType: "manufacturing",
          priceAnchor: 500_000,
          bookValueAnchor: 1_000_000,
          capitalStock: 200,
          profitMargin: 15,
        },
        {
          sectorId: "good",
          sellerCorpId: "other",
          sellerRootId: "rootB",
          stateId: "TX",
          countryId: "US",
          sectorType: "manufacturing",
          priceAnchor: 650_000,
          bookValueAnchor: 1_000_000,
          capitalStock: 200,
          profitMargin: 15,
        },
      ],
    });
    expect(pick?.sectorId).toBe("good");
  });

  it("buys back shares only when cash-rich and preserving >=20% float", () => {
    const plan = selectNppShareBuyback({
      equityAllowed: true,
      isStateOwned: false,
      isPrivate: false,
      passive: false,
      profitable: true,
      cashLocal: 5_000_000,
      cashFloorLocal: 500_000,
      totalShares: 1_000_000,
      publicFloat: 400_000,
      sharePriceLocal: 10,
      bookValuePerShareLocal: 12,
    });
    expect(plan).not.toBeNull();
    expect(plan!.shares).toBeLessThanOrEqual(20_000);
  });

  it("STRICTLY blocks share issuance for formalized subsidiaries and >50% corporate-controlled firms", () => {
    const base = {
      equityAllowed: true,
      allowInvestment: true,
      isStateOwned: false,
      isPrivate: false,
      isFormalizedSubsidiary: false,
      maxCorporateHolderShareFraction: 0.2,
      passive: false,
      distressed: false,
      hasOpenVoteOrPendingIssuance: false,
      cooldownClear: true,
      strategy: "expand",
      profitable: true,
      marginPct: 16,
      cashLocal: 400_000,
      cashFloorLocal: 500_000,
      totalShares: 1_000_000,
      sharePriceLocal: 10,
      poolCashLocal: 50_000_000,
    };
    expect(selectNppShareIssuance(base)).not.toBeNull();
    expect(selectNppShareIssuance({ ...base, isFormalizedSubsidiary: true })).toBeNull();
    expect(selectNppShareIssuance({ ...base, maxCorporateHolderShareFraction: 0.51 })).toBeNull();
  });
});
