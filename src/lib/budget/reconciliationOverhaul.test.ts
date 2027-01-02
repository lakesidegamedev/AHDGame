import { afterEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { displayRevenueEntries } from "@/components/budget/treasury/displayRevenue";
import { US_NATIONAL_BUDGET_2027 } from "@/lib/countries/us/data/nationalBudget2027";
import { states2027 } from "@/lib/countries/us/data/usStates2027";
import { US_LAWS } from "@/lib/countries/us/data/usLaws";
import { US_STATE_TAX_LAWS } from "@/lib/countries/us/data/usStateTaxLaws";
import {
  US_STATE_TAX_PROFILES,
  getUsStateTaxProfile,
} from "@/lib/countries/us/data/usStateTaxProfiles";
import { buildNationalBudgetSeed, generateStateBudgets } from "@/lib/seeds/reference/budgets";
import { formulaGrants } from "@/lib/seeds/reference/formulaGrants";
import { formulaGrantPool, programCostsNetOfGrants } from "@/lib/budget/rules/formulaGrants";
import { calculateFederalRevenue } from "@/lib/budget/revenue";
import { computeStateRevenueFromBases } from "@/lib/budget/rules/stateRevenue";
import { runWithAppropriationsFlags } from "@/lib/appropriations/runtimeScope";
import { projectLawToLegislationType } from "@/lib/politicalLegislation/project";
import { resolveResetTaxProvisionFields } from "@/lib/resetLegislation/resolveTaxProvision";
import { applyTaxRateChange } from "@/lib/legislation/enactTaxRate";
import { sweepCharteredBankLevy } from "@/lib/turn/bankingLevySweep";
import { planResetCashTurn } from "@/lib/resetFinance/rules/cashTurn";
import { includedAuthorityPerTurn } from "@/lib/governmentFinance/rules/appropriation";
import { amendNationalOmnibusBill } from "@/lib/appropriations/amendments";
import { fiscalPeriod } from "@/lib/appropriations/rules";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import type { Bill, Character, FederalBudget, StateBudget } from "@/lib/db/types";

vi.mock("@/lib/budget/publicEnterpriseRevenue", () => ({
  calculateCountryOwnedBudgetRevenue: vi.fn().mockResolvedValue({ healthcareIncome: 0, other: 0 }),
  loadPlantsBudgetContext: vi
    .fn()
    .mockResolvedValue({ plantsEnabled: false, currentTurn: null, rampTurns: 24 }),
}));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/notifications", () => ({
  createNotification: vi.fn(async () => undefined),
  createNotifications: vi.fn(async () => undefined),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("US 2027 federal budget breakdown and reconciliation", () => {
  it("breaks out the $1,300.6B other bucket into named functions summing to exact $7,395.8B outlays", () => {
    const seeded = buildNationalBudgetSeed(US_NATIONAL_BUDGET_2027);
    const { byCategory, stateGrants, debtInterest, total } = seeded.spending;

    expect(byCategory.incomeSecurity).toBeGreaterThan(0);
    expect(byCategory.veterans).toBeGreaterThan(0);
    expect(byCategory.justice).toBeGreaterThan(0);
    expect(byCategory.scienceAndEnergy).toBeGreaterThan(0);
    expect(byCategory.housingAndAgriculture).toBeGreaterThan(0);
    expect(byCategory.foreignAffairs).toBeGreaterThan(0);
    expect(byCategory.other).toBeGreaterThan(0);

    const brokenOutSum =
      byCategory.incomeSecurity +
      byCategory.veterans +
      byCategory.justice +
      byCategory.scienceAndEnergy +
      byCategory.housingAndAgriculture +
      byCategory.foreignAffairs +
      byCategory.other;
    expect(brokenOutSum).toBe(1_300_600_000_000);

    const allCategorySum = Object.values(byCategory).reduce((sum, v) => sum + v, 0);
    expect(allCategorySum + stateGrants + debtInterest).toBe(total);
    expect(total).toBe(7_395_800_000_000);
  });

  it("splits excise and estate receipts out of otherRevenue preserving exact $5,403.57B FY2026 receipts with zero double-counting", async () => {
    const seeded = buildNationalBudgetSeed(US_NATIONAL_BUDGET_2027);
    expect(seeded.taxRates.exciseDuty).toBe(4);
    expect(seeded.taxRates.estateTax).toBe(6);
    expect(seeded.revenue.exciseDuty).toBe(104_960_000_000);
    expect(seeded.revenue.estateTax).toBe(35_424_000_000);
    expect(seeded.revenue.other).toBe(224_216_000_000);
    expect(
      (seeded.revenue.exciseDuty ?? 0) + (seeded.revenue.estateTax ?? 0) + seeded.revenue.other
    ).toBe(364_600_000_000);
    expect(seeded.revenue.total).toBe(5_403_565_600_000);

    const memory = createInMemoryDb();
    memory.seed("gameState", [
      { _id: "current", preset: "2027-default", currentTurn: 1, universalTaxesEnabled: true },
    ]);
    memory.seed("federalBudget", [seeded]);

    const live = await calculateFederalRevenue(
      memory as unknown as Db,
      seeded.taxRates,
      "federal",
      seeded as unknown as FederalBudget
    );
    expect(live.exciseDuty).toBeCloseTo(104_960_000_000, 0);
    expect(live.estateTax).toBeCloseTo(35_424_000_000, 0);
    expect(live.other).toBeCloseTo(224_216_000_000, 0);
    expect(live.total).toBeCloseTo(5_403_565_600_000, 0);

    const displayedSum = displayRevenueEntries(live).reduce((sum, [, v]) => sum + v, 0);
    expect(displayedSum).toBeCloseTo(live.total, 2);
  });

  it("keeps US 2027 formula grants (~18.5%, ~$1.0T) within Highway/Education caps with zero bleed from Defense or Social Security", () => {
    const seeded = buildNationalBudgetSeed(US_NATIONAL_BUDGET_2027);
    const pool = formulaGrantPool(seeded.revenue.total, formulaGrants);
    expect(pool / seeded.revenue.total).toBeCloseTo(0.185, 6);
    expect(pool).toBeCloseTo(999_659_636_000, -3);

    const before = seeded.spending.byCategory;
    const net = programCostsNetOfGrants(before, pool, formulaGrants);

    expect(net.defense).toBe(before.defense);
    expect(net.socialSecurity).toBe(before.socialSecurity);
    expect(net.veterans).toBe(before.veterans);
    expect(net.infrastructure).toBeGreaterThan(before.infrastructure * 0.2);
    expect(net.education).toBeGreaterThan(before.education * 0.2);
    expect(
      Object.values(before).reduce((a, b) => a + b, 0) -
        Object.values(net).reduce((a, b) => a + b, 0)
    ).toBeCloseTo(pool, 2);
  });
});

describe("50-state + DC US tax profiles and state revenue/expense reconciliation", () => {
  it("covers all 51 jurisdictions in states2027 with realistic rate profiles and exact row-to-total reconciliation", () => {
    expect(Object.keys(US_STATE_TAX_PROFILES)).toHaveLength(51);

    for (const noInc of ["AK", "FL", "NV", "NH", "SD", "TN", "TX", "WA", "WY"]) {
      const profile = getUsStateTaxProfile(noInc)!;
      expect(profile.taxRates.incomeTaxLow, noInc).toBe(0);
      expect(profile.taxRates.incomeTaxMiddle, noInc).toBe(0);
      expect(profile.taxRates.incomeTaxHigh, noInc).toBe(0);
    }
    expect(getUsStateTaxProfile("WA")!.taxRates.capitalGainsTaxHigh).toBe(7);

    for (const noSales of ["AK", "DE", "MT", "NH", "OR"]) {
      expect(getUsStateTaxProfile(noSales)!.taxRates.salesTax, noSales).toBe(0);
    }

    for (const resourceState of ["AK", "TX", "WY", "ND", "NM", "OK", "LA", "WV"]) {
      expect(
        getUsStateTaxProfile(resourceState)!.taxRates.severanceTax,
        resourceState
      ).toBeGreaterThan(0);
    }

    const generated = generateStateBudgets(
      states2027.map((s) => ({ id: s._id, population: s.population, gdp: s.gdp, countryId: "US" })),
      2027
    );
    expect(generated).toHaveLength(51);

    for (const sb of generated) {
      const profile = getUsStateTaxProfile(sb.stateId)!;
      const shareSum = Object.values(profile.spendingShares).reduce((a, b) => a + b, 0);
      expect(shareSum, sb.stateId).toBeCloseTo(1, 10);

      const rev = sb.revenue;
      const revRowSum =
        rev.incomeTax +
        (rev.capitalGainsTax ?? 0) +
        rev.salesTax +
        rev.domesticCorporateTax +
        rev.foreignCorporateTax +
        rev.propertyTax +
        (rev.exciseTax ?? 0) +
        (rev.severanceTax ?? 0) +
        (rev.estateTax ?? 0) +
        (rev.tradeTax ?? 0) +
        rev.federalGrants +
        (rev.resourceRoyalties ?? 0) +
        rev.other;
      expect(revRowSum, `revenue rows for ${sb.stateId}`).toBeCloseTo(rev.total, 2);

      const spendRowSum = Object.values(sb.spending.byCategory).reduce((a, b) => a + b, 0);
      expect(spendRowSum, `spending rows for ${sb.stateId}`).toBeCloseTo(sb.spending.total, 2);
      expect(Object.keys(sb.spending.byCategory).sort()).toEqual([
        "education",
        "environmentAndEnergy",
        "healthcare",
        "other",
        "pensionsAndBenefits",
        "publicSafety",
        "transportation",
        "welfareAndHousing",
      ]);

      const recomputed = computeStateRevenueFromBases({
        bases: sb.taxBases,
        taxRates: sb.taxRates,
        incomeTaxShares: sb.incomeTaxShares,
        federalGrants: sb.revenue.federalGrants,
        other: sb.revenue.other,
        resourceRoyalties: sb.revenue.resourceRoyalties,
        stateGdp: sb.stateGdp,
      });
      expect(recomputed.total, `recomputed revenue for ${sb.stateId}`).toBeCloseTo(rev.total, 2);
    }
  });
});

describe("standalone universal federal and US state tax bill enactment (independent of appropriations)", () => {
  it("validates bounds, resolves, and enacts all 8 universal federal taxes with appropriations OFF", async () => {
    const memory = createInMemoryDb();
    const seeded = buildNationalBudgetSeed(US_NATIONAL_BUDGET_2027);
    memory.seed("gameState", [
      {
        _id: "current",
        preset: "2027-default",
        currentTurn: 5,
        appropriationsEnabled: false,
        universalTaxesEnabled: true,
      },
    ]);
    memory.seed("federalBudget", [seeded]);

    const targets: Array<[string, number]> = [
      ["us.tax.exciseDuty", 5],
      ["us.tax.carbonTax", 1],
      ["us.tax.resourceWindfallTax", 1],
      ["us.tax.digitalServicesTax", 1],
      ["us.tax.stampDuty", 0.5],
      ["us.tax.bankLevy", 0.5],
      ["us.tax.estateTax", 7],
      ["us.tax.wealthTax", 0.75],
    ];

    await runWithAppropriationsFlags(
      { startTurn: null, enforceAnnualAppropriations: false, universalTaxesEnabled: true },
      async () => {
        for (const [lawId, rate] of targets) {
          const law = US_LAWS.find((entry) => entry.id === lawId)!;
          expect(law, lawId).toBeDefined();
          const projected = projectLawToLegislationType(law);

          // Out-of-bounds rejected cleanly.
          const bad = await resolveResetTaxProvisionFields(
            memory as unknown as Db,
            projected,
            105,
            undefined,
            "US",
            "national"
          );
          expect(bad.ok, `${lawId} out of bounds`).toBe(false);

          const resolved = await resolveResetTaxProvisionFields(
            memory as unknown as Db,
            projected,
            rate,
            undefined,
            "US",
            "national"
          );
          expect(resolved, lawId).toMatchObject({ ok: true, fields: { proposedRate: rate } });

          await applyTaxRateChange(memory as unknown as Db, projected, rate, "federal", 0, "US");
        }
      }
    );

    const updated = (await memory
      .collection("federalBudget")
      .findOne({ _id: "federal" })) as unknown as FederalBudget;
    expect(updated.taxRates.exciseDuty).toBe(5);
    expect(updated.taxRates.carbonTax).toBe(1);
    expect(updated.taxRates.resourceWindfallTax).toBe(1);
    expect(updated.taxRates.digitalServicesTax).toBe(1);
    expect(updated.taxRates.stampDuty).toBe(0.5);
    expect(updated.taxRates.bankLevy).toBe(0.5);
    expect(updated.taxRates.estateTax).toBe(7);
    expect(updated.taxRates.wealthTax).toBe(0.75);

    expect(updated.revenue.carbonTax).toBeGreaterThan(0);
    expect(updated.revenue.resourceWindfallTax).toBeGreaterThan(0);
    expect(updated.revenue.digitalServicesTax).toBeGreaterThan(0);
    expect(updated.revenue.stampDuty).toBeGreaterThan(0);
    expect(updated.revenue.bankLevy).toBeGreaterThan(0);
    expect(updated.revenue.estateTax).toBeGreaterThan(0);
    expect(updated.revenue.wealthTax).toBeGreaterThan(0);

    const displaySum = displayRevenueEntries(updated.revenue).reduce((sum, [, v]) => sum + v, 0);
    expect(displaySum).toBeCloseTo(updated.revenue.total, 2);
  });

  it("validates bounds, resolves, and enacts all 3 new US state taxes while preserving sibling state rates", async () => {
    const memory = createInMemoryDb();
    const [tx] = generateStateBudgets(
      [{ id: "TX", population: 31_000_000, gdp: 2_700_000, countryId: "US" }],
      2027
    );
    memory.seed("stateBudgets", [tx as unknown as Record<string, unknown>]);

    const targets: Array<[string, number, number]> = [
      ["us.tax.stateExciseTax", 7.5, 30],
      ["us.tax.stateSeveranceTax", 8.0, 25],
      ["us.tax.stateEstateTax", 6.5, 30],
    ];

    for (const [lawId, rate, overMax] of targets) {
      const law = US_STATE_TAX_LAWS.find((entry) => entry.id === lawId)!;
      const projected = projectLawToLegislationType(law);

      const rejected = await resolveResetTaxProvisionFields(
        memory as unknown as Db,
        projected,
        overMax,
        undefined,
        "US",
        "regional",
        "TX"
      );
      expect(rejected.ok, `${lawId} over max`).toBe(false);

      const resolved = await resolveResetTaxProvisionFields(
        memory as unknown as Db,
        projected,
        rate,
        undefined,
        "US",
        "regional",
        "TX"
      );
      expect(resolved, lawId).toMatchObject({ ok: true, fields: { proposedRate: rate } });

      await applyTaxRateChange(memory as unknown as Db, projected, rate, "TX", 0, "US");
    }

    const updated = (await memory
      .collection("stateBudgets")
      .findOne({ _id: "TX", countryId: "US" })) as unknown as StateBudget;
    expect(updated.taxRates.exciseTax).toBe(7.5);
    expect(updated.taxRates.severanceTax).toBe(8.0);
    expect(updated.taxRates.estateTax).toBe(6.5);
    expect(updated.revenue.exciseTax).toBeGreaterThan(0);
    expect(updated.revenue.severanceTax).toBeGreaterThan(0);
    expect(updated.revenue.estateTax).toBeGreaterThan(0);
    expect(updated.surplus).toBeCloseTo(updated.revenue.total - updated.spending.total, 2);
  });
});

describe("fiscal and cash reconciliation bug fixes", () => {
  it("credits bankLevy exactly once end-to-end through revenue.total and planResetCashTurn without double-crediting", async () => {
    const bankId = new ObjectId();
    const memory = createInMemoryDb();
    memory.seed("gameState", [
      {
        _id: "current",
        preset: "2027-default",
        universalTaxesEnabled: true,
        resetWorldId: "world-2027",
        metricsSystemVersion: "v2",
        cabinetSystemVersion: "v2",
      },
    ]);
    memory.seed("federalBudget", [
      {
        _id: "federal",
        countryId: "US",
        gdp: 0,
        taxRates: {
          incomeTax: 0,
          domesticCorporateTax: 0,
          foreignCorporateTax: 0,
          payrollTax: 0,
          tariffs: 0,
          salesTax: 0,
          bankLevy: 1.0,
        },
        taxBases: {
          taxableIncome: 0,
          domesticCorporateProfits: 0,
          foreignCorporateProfits: 0,
          wagesAndSalaries: 0,
          importValue: 0,
          taxableSales: 0,
        },
        revenue: { healthcareIncome: 0, other: 0 },
        treasuryBalance: 0,
        treasuryCashLocal: 0,
      },
    ]);
    memory.seed("resetNationalTreasuries", [
      { _id: "US", countryId: "US", worldId: "world-2027", cash: 500_000_000 },
    ]);
    memory.seed("corporations", [
      {
        _id: bankId,
        countryId: "US",
        bankCharter: {
          status: "active",
          bankCash: 10_000_000_000,
          totalDeposits: 48_000_000_000,
          interbankBorrowings: 0,
        },
      },
    ]);

    const first = await sweepCharteredBankLevy(memory as unknown as Db, 10);
    expect(first.totalCollectedByCountryLocal.US).toBeCloseTo(10_000_000, 2);

    // Sweep records receipts on federalBudget but must NOT increment treasury cash directly,
    // because revenue.bankLevy -> revenue.total pays into treasury cash in the cash settlement turn.
    const resetBeforeSettlement = await memory
      .collection("resetNationalTreasuries")
      .findOne({ _id: "US" });
    const fedBudget = (await memory
      .collection("federalBudget")
      .findOne({ _id: "federal" })) as unknown as FederalBudget;
    expect(resetBeforeSettlement?.cash).toBe(500_000_000);
    expect(fedBudget.treasuryBalance).toBe(0);
    expect(fedBudget.treasuryCashLocal).toBe(0);
    expect(fedBudget.bankLevyCharterReceiptsLocal?.receiptsLocal).toBeCloseTo(10_000_000, 2);

    // Retry on the same turn must not double-charge the bank or alter recorded receipts.
    await sweepCharteredBankLevy(memory as unknown as Db, 10);
    const bankAfterRetry = await memory.collection("corporations").findOne({ _id: bankId });
    expect((bankAfterRetry?.bankCharter as Record<string, unknown>)?.bankCash).toBeCloseTo(
      9_990_000_000,
      2
    );

    // Flow the swept receipts through calculateFederalRevenue and planResetCashTurn:
    // a $10M bank levy debit must produce exactly $10M (never $20M) in treasury cash.
    const liveRevenue = await calculateFederalRevenue(
      memory as unknown as Db,
      fedBudget.taxRates,
      "federal",
      fedBudget
    );
    expect(liveRevenue.bankLevy).toBeCloseTo(480_000_000, 2);
    expect(liveRevenue.total).toBeCloseTo(480_000_000, 2);

    const settled = planResetCashTurn({
      treasury: {
        _id: "US",
        countryId: "US",
        worldId: "world-2027",
        sourceTurn: 1,
        settledThroughTurn: 9,
        cash: 500_000_000,
        debt: 0,
        debtCeiling: 100_000_000_000,
        emergencyAdvance: 0,
        arrears: { interest: 0, mandatory: 0, grants: 0, existing: 0, new: 0 },
      },
      turn: 10,
      claims: [],
      flows: {
        revenue: includedAuthorityPerTurn(Math.round(liveRevenue.total), 10),
        annualInterestRate: 0,
        periodsPerYear: 48,
        bondProceeds: 0,
        bondFaceIssued: 0,
        bondMaturityCashPaid: 0,
        bondFaceRetired: 0,
        bondCouponCashPaid: 0,
        bondServiceAlreadyFunded: false,
      },
    });
    expect(settled.next.cash).toBeCloseTo(510_000_000, 2);
  });

  it("includes automationLevy in calculateFederalRevenue.total and reconciles displayRevenueEntries", async () => {
    const memory = createInMemoryDb();
    memory.seed("gameState", [
      { _id: "current", preset: "2027-default", universalTaxesEnabled: true },
    ]);
    memory.seed("federalBudget", [
      {
        _id: "federal",
        countryId: "US",
        gdp: 10_000_000_000,
        taxBases: {
          taxableIncome: 3_000_000_000,
          domesticCorporateProfits: 500_000_000,
          foreignCorporateProfits: 100_000_000,
          wagesAndSalaries: 2_000_000_000,
          importValue: 500_000_000,
          taxableSales: 4_000_000_000,
        },
        automationLevyReceiptsLocal: 1_000_000, // 48M/yr
        revenue: { healthcareIncome: 0, other: 10_000_000 },
      },
    ]);

    const rev = await calculateFederalRevenue(
      memory as unknown as Db,
      {
        incomeTax: 10,
        domesticCorporateTax: 20,
        foreignCorporateTax: 20,
        payrollTax: 5,
        tariffs: 0,
        salesTax: 0,
      },
      "federal"
    );
    expect(rev.automationLevy).toBe(48_000_000);
    expect(rev.total).toBeCloseTo(
      rev.incomeTax +
        rev.domesticCorporateTax +
        rev.foreignCorporateTax +
        rev.payrollTax +
        (rev.automationLevy ?? 0) +
        rev.other,
      2
    );
    const displayed = displayRevenueEntries(rev);
    expect(displayed.find(([k]) => k === "automationLevy")?.[1]).toBe(48_000_000);
    expect(displayed.reduce((sum, [, v]) => sum + v, 0)).toBeCloseTo(rev.total, 2);
  });

  it("blocks universal tax amendments in amendNationalOmnibusBill when universalTaxesEnabled is false", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const leaderId = new ObjectId();
    const billId = new ObjectId();

    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 10,
        currentYear: 2027,
        preset: "2027-default",
        appropriationsEnabled: true,
        appropriationsStartTurn: 1,
        universalTaxesEnabled: false,
      },
    ]);
    memory.seed("congressLeaders", [
      { _id: new ObjectId(), role: "majority_leader_house", characterId: leaderId, party: "1" },
    ]);
    memory.seed("electedOfficials", [
      {
        _id: new ObjectId(),
        characterId: leaderId,
        countryId: "US",
        officeType: "house",
        party: "1",
        isNPP: false,
        seatsHeld: 1,
      },
    ]);
    memory.seed("federalBudget", [
      {
        _id: "federal",
        countryId: "US",
        fiscalYear: 2027,
        gdp: 30_000_000_000_000,
        revenue: { total: 5_000_000_000_000, other: 0 },
        spending: {
          byCategory: { education: 100_000_000_000 },
          stateGrants: 0,
          debtInterest: 0,
          total: 100_000_000_000,
          supplyPrograms: [
            {
              programId: "prog_edu",
              category: "education",
              annual: 100_000_000_000,
              protected: false,
            },
          ],
        },
        taxRates: {
          incomeTax: 20,
          domesticCorporateTax: 21,
          foreignCorporateTax: 21,
          payrollTax: 15,
          tariffs: 0,
          salesTax: 0,
        },
      },
    ]);
    const { periodStart } = fiscalPeriod(10, getFiscalCalendarConfig("US").startTurnInYear);
    const billDoc = {
      _id: billId,
      title: "FY2027 Omnibus Appropriations Act",
      category: "appropriations",
      countryId: "US",
      status: "active",
      currentChamber: "house",
      votingEndsAt: new Date(Date.now() + 3_600_000),
      votingEndsOnTurn: 34,
      supplyPlan: {
        kind: "omnibus",
        periodStart,
        durationYears: 2,
        escalation: { mode: "none" },
        lines: [],
      },
    };
    memory.seed("bills", [billDoc]);

    const result = await amendNationalOmnibusBill(db, {
      character: {
        _id: leaderId,
        name: "Majority Leader",
        countryId: "US",
        party: "1",
      } as Character,
      bill: billDoc as unknown as Bill,
      countryId: "US",
      input: {
        lines: [],
        taxChanges: [{ taxType: "carbonTax", rate: 10 }],
      },
    });
    expect(result.status).toBe(409);
    expect((result.body as { error?: string }).error).toContain("universal tax suite gate is off");

    // Flip gate on and confirm the universal tax amendment is accepted.
    await memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { universalTaxesEnabled: true } });
    const allowed = await amendNationalOmnibusBill(db, {
      character: {
        _id: leaderId,
        name: "Majority Leader",
        countryId: "US",
        party: "1",
      } as Character,
      bill: billDoc as unknown as Bill,
      countryId: "US",
      input: {
        lines: [],
        taxChanges: [{ taxType: "carbonTax", rate: 10 }],
      },
    });
    expect(allowed.status).toBe(200);
  });
});
