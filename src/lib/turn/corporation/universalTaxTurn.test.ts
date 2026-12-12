import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { operatingMethodId } from "@/lib/corporations/rules/methodAdoption";
import { assessSectorUniversalTaxes } from "@/lib/budget/rules/corporateUniversalTaxes";
import {
  nettedUniversalTaxRevenue,
  universalTaxProxyBase,
} from "@/lib/budget/rules/universalTaxes";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  accumulateSectorUniversalTaxes,
  buildUniversalTaxRatesByCountry,
  buildUniversalTaxReceiptBulkOps,
  convertCountryUniversalReceiptsToLocal,
  type UniversalTaxAccumulatorByCountry,
} from "./universalTaxTurn";

describe("corporation turn universal tax pipeline (fossil vs green energy + FX + netting)", () => {
  it("deducts Carbon Tax from fossil energy corp, charges $0 to solar/wind/nuclear, converts FX, and nets without double-counting", () => {
    const budgets = [
      {
        _id: "federal",
        countryId: "US",
        taxRates: {
          incomeTax: 22,
          domesticCorporateTax: 21,
          foreignCorporateTax: 21,
          payrollTax: 15,
          tariffs: 0,
          salesTax: 0,
          carbonTax: 20,
          exciseDuty: 10,
          resourceWindfallTax: 15,
          digitalServicesTax: 5,
          stampDuty: 1,
          bankLevy: 0.5,
        },
      },
      {
        _id: "JP",
        countryId: "JP",
        taxRates: {
          incomeTax: 20,
          domesticCorporateTax: 23,
          foreignCorporateTax: 23,
          payrollTax: 15,
          tariffs: 0,
          salesTax: 10,
          carbonTax: 15,
        },
      },
    ];

    const ratesByCountry = buildUniversalTaxRatesByCountry(budgets);
    expect(ratesByCountry.has("US")).toBe(true);
    expect(ratesByCountry.has("JP")).toBe(true);

    const acc: UniversalTaxAccumulatorByCountry = new Map();

    // Two identical US energy sites ($10M/turn revenue, $2M/turn profit):
    // Site A runs conventional fossil ("standard"); Site B runs "solar".
    const fossilSite = {
      _id: new ObjectId(),
      strategyId: "standard",
      transitionFromStrategyId: null,
      transitionStartTurn: null,
    };
    const solarSite = {
      _id: new ObjectId(),
      strategyId: "solar",
      transitionFromStrategyId: null,
      transitionStartTurn: null,
    };
    // Site C in Japan is mid-build transitioning from standard -> wind (still operating standard on turn 20)
    const jpBuildingWindSite = {
      _id: new ObjectId(),
      strategyId: "wind",
      transitionFromStrategyId: "standard",
      transitionStartTurn: 25,
    };

    const fossilAssessment = assessSectorUniversalTaxes({
      countryId: "US",
      sectorType: "energy",
      methodId: operatingMethodId(fossilSite, 20),
      hourlyRevenueAnchor: 10_000_000,
      sectorTaxableProfitAnchor: 2_000_000,
      isStateOwned: false,
      rates: ratesByCountry.get("US"),
    });
    const solarAssessment = assessSectorUniversalTaxes({
      countryId: "US",
      sectorType: "energy",
      methodId: operatingMethodId(solarSite, 20),
      hourlyRevenueAnchor: 10_000_000,
      sectorTaxableProfitAnchor: 2_000_000,
      isStateOwned: false,
      rates: ratesByCountry.get("US"),
    });
    const jpAssessment = assessSectorUniversalTaxes({
      countryId: "JP",
      sectorType: "energy",
      methodId: operatingMethodId(jpBuildingWindSite, 20),
      hourlyRevenueAnchor: 4_000_000,
      sectorTaxableProfitAnchor: 800_000,
      isStateOwned: false,
      rates: ratesByCountry.get("JP"),
    });

    // Fossil pays $500k Carbon Tax; Solar pays $0 Carbon Tax (both still pay identical excise & windfall)
    expect(fossilAssessment.carbonTaxAnchor).toBeCloseTo(500_000, 2);
    expect(solarAssessment.carbonTaxAnchor).toBe(0);
    expect(fossilAssessment.exciseTaxAnchor).toBeCloseTo(200_000, 2);
    expect(solarAssessment.exciseTaxAnchor).toBeCloseTo(200_000, 2);
    expect(fossilAssessment.resourceWindfallTaxAnchor).toBeCloseTo(300_000, 2);
    expect(solarAssessment.resourceWindfallTaxAnchor).toBeCloseTo(300_000, 2);
    // Japan site still building wind pays conventional fossil carbon tax until turn 25
    expect(jpAssessment.carbonTaxAnchor).toBeCloseTo(150_000, 2);

    // Apply 50% tax-loss carryforward to fossil corp: profit-based windfall halves, carbon & excise stay unscaled
    accumulateSectorUniversalTaxes(acc, "US", fossilAssessment, 0.5);
    accumulateSectorUniversalTaxes(acc, "US", solarAssessment, 1.0);
    accumulateSectorUniversalTaxes(acc, "JP", jpAssessment, 1.0);

    const fx = new Map<CurrencyCode, number>([
      ["USD", 1],
      ["JPY", 150],
    ]);
    const usLocal = convertCountryUniversalReceiptsToLocal("US", acc.get("US"), fx);
    const jpLocal = convertCountryUniversalReceiptsToLocal("JP", acc.get("JP"), fx);

    // US Carbon Tax: combined coveredBase = $5M/turn ($2.5M fossil + $2.5M solar), receipts = $500k/turn (fossil only)
    expect(usLocal.carbonTax?.coveredBaseLocal).toBeCloseTo(5_000_000, 2);
    expect(usLocal.carbonTax?.taxableBaseLocal).toBeCloseTo(2_500_000, 2);
    expect(usLocal.carbonTax?.receiptsLocal).toBeCloseTo(500_000, 2);
    // US Resource Windfall: $300k * 0.5 (carryforward) + $300k = $450k
    expect(usLocal.resourceWindfallTax?.receiptsLocal).toBeCloseTo(450_000, 2);
    // Japan Carbon Tax converted into JPY at 150 JPY/anchor: 150,000 * 150 = 22.5M JPY/turn
    expect(jpLocal.carbonTax?.receiptsLocal).toBeCloseTo(22_500_000, 2);

    // Feed US receipts directly into nettedUniversalTaxRevenue against a $20T US GDP
    const usGdp = 20_000_000_000_000;
    const carbonNetted = nettedUniversalTaxRevenue({
      proxyBaseLocal: universalTaxProxyBase("carbonTax", usGdp, "US"),
      ratePct: 20,
      annualizedRealReceiptsLocal: usLocal.carbonTax!.receiptsLocal * TURNS_PER_YEAR,
      annualizedCoveredBaseLocal: usLocal.carbonTax!.coveredBaseLocal * TURNS_PER_YEAR,
    });
    // Proxy = $1.2T -> background = $1.2T - ($5M * 48 = $240M), real receipts = $500k * 48 = $24M
    // Notice $240M * 20% would have been $48M if both plants were fossil, so Solar cleanly cuts national revenue by $24M!
    expect(carbonNetted.realReceiptsLocal).toBeCloseTo(24_000_000, 2);
    expect(carbonNetted.totalReceiptsLocal).toBeCloseTo(usGdp * 0.06 * 0.2 - 24_000_000, 0);

    // Verify bulk-write helper skips already-updated budgets and emits ops for remaining countries
    const extraOps = buildUniversalTaxReceiptBulkOps({
      federalBudgets: budgets,
      accumulator: acc,
      exchangeRatesByCurrency: fx,
      alreadyUpdatedBudgetIds: new Set(["federal"]),
    });
    expect(extraOps).toHaveLength(1);
    expect((extraOps[0] as { updateOne: { filter: { _id: string } } }).updateOne.filter._id).toBe(
      "JP"
    );
  });
});
