import { describe, it, expect } from "vitest";
import { operatingMethodId } from "@/lib/corporations/rules/methodAdoption";
import {
  ZERO_CORPORATE_UNIVERSAL_TAX_RATES,
  assessCharteredBankLevy,
  assessSectorUniversalTaxes,
  assessStockTradeStampDuty,
} from "./corporateUniversalTaxes";

describe("corporateUniversalTaxes rules", () => {
  it("charges Fossil energy full Carbon Tax, Gas 45%, and Solar/Wind/Hydro/Nuclear $0", () => {
    const rates = { ...ZERO_CORPORATE_UNIVERSAL_TAX_RATES, carbonTax: 20 };
    const common = {
      countryId: "US",
      sectorType: "energy" as const,
      hourlyRevenueAnchor: 10_000_000,
      sectorTaxableProfitAnchor: 2_000_000,
      isStateOwned: false,
      rates,
    };

    const fossil = assessSectorUniversalTaxes({ ...common, methodId: "standard" });
    const gas = assessSectorUniversalTaxes({ ...common, methodId: "gas_fired" });
    const solar = assessSectorUniversalTaxes({ ...common, methodId: "solar" });
    const wind = assessSectorUniversalTaxes({ ...common, methodId: "wind" });
    const hydro = assessSectorUniversalTaxes({ ...common, methodId: "hydroelectric" });
    const nuclear = assessSectorUniversalTaxes({ ...common, methodId: "nuclear" });

    // 10M * 0.25 * 1.0 * 20% = 500,000
    expect(fossil.carbonTaxAnchor).toBeCloseTo(500_000, 4);
    expect(gas.carbonTaxAnchor).toBeCloseTo(225_000, 4);
    expect(solar.carbonTaxAnchor).toBe(0);
    expect(wind.carbonTaxAnchor).toBe(0);
    expect(hydro.carbonTaxAnchor).toBe(0);
    expect(nuclear.carbonTaxAnchor).toBe(0);

    // Zero-emission energy plants still report coveredBaseAnchor for GDP-proxy decarbonization netting
    expect(solar.items).toHaveLength(1);
    expect(solar.items[0]?.coveredBaseAnchor).toBeCloseTo(2_500_000, 4);
    expect(solar.items[0]?.taxableBaseAnchor).toBe(0);
    expect(solar.items[0]?.taxAnchor).toBe(0);
  });

  it("keeps charging old-method Carbon Tax while a green retool is still building, then drops to $0 on completion", () => {
    const rates = { ...ZERO_CORPORATE_UNIVERSAL_TAX_RATES, carbonTax: 20 };
    const sector = {
      strategyId: "solar",
      transitionFromStrategyId: "standard",
      transitionStartTurn: 50,
    };

    const duringBuild = assessSectorUniversalTaxes({
      countryId: "DE",
      sectorType: "energy",
      methodId: operatingMethodId(sector, 45),
      hourlyRevenueAnchor: 10_000_000,
      sectorTaxableProfitAnchor: 2_000_000,
      isStateOwned: false,
      rates,
    });
    const afterBuild = assessSectorUniversalTaxes({
      countryId: "DE",
      sectorType: "energy",
      methodId: operatingMethodId(sector, 50),
      hourlyRevenueAnchor: 10_000_000,
      sectorTaxableProfitAnchor: 2_000_000,
      isStateOwned: false,
      rates,
    });

    expect(duringBuild.carbonTaxAnchor).toBeCloseTo(500_000, 4);
    expect(afterBuild.carbonTaxAnchor).toBe(0);
  });

  it("targets each corporate universal tax strictly to its intended sectors and methods", () => {
    const allRates = {
      exciseDuty: 10,
      carbonTax: 10,
      resourceWindfallTax: 25,
      digitalServicesTax: 5,
      stampDuty: 1,
      bankLevy: 0.5,
    };

    // Unprofitable coal mine: pays carbon tax, pays $0 profit-based resource windfall tax
    const losingMine = assessSectorUniversalTaxes({
      countryId: "US",
      sectorType: "extraction",
      methodId: "coal_mining",
      hourlyRevenueAnchor: 10_000_000,
      sectorTaxableProfitAnchor: 0,
      isStateOwned: false,
      rates: allRates,
    });
    expect(losingMine.carbonTaxAnchor).toBeCloseTo(300_000, 4); // 10M * 0.25 * 1.2 * 10%
    expect(losingMine.resourceWindfallTaxAnchor).toBe(0);
    expect(losingMine.digitalServicesTaxAnchor).toBe(0);
    expect(losingMine.bankLevyTaxAnchor).toBe(0);

    // Profitable oil/gas extraction: pays both carbon tax AND 25% windfall surcharge on profit
    const profitableOil = assessSectorUniversalTaxes({
      countryId: "UK",
      sectorType: "extraction",
      methodId: "oil_gas",
      hourlyRevenueAnchor: 10_000_000,
      sectorTaxableProfitAnchor: 3_000_000,
      isStateOwned: false,
      rates: allRates,
    });
    expect(profitableOil.resourceWindfallTaxAnchor).toBeCloseTo(750_000, 4);

    // Pure software tech corp: pays full DST, $0 carbon, $0 excise, $0 windfall
    const softwareTech = assessSectorUniversalTaxes({
      countryId: "FR",
      sectorType: "technology",
      methodId: "software",
      hourlyRevenueAnchor: 10_000_000,
      sectorTaxableProfitAnchor: 3_000_000,
      isStateOwned: false,
      rates: allRates,
    });
    expect(softwareTech.digitalServicesTaxAnchor).toBeCloseTo(500_000, 4);
    expect(softwareTech.carbonTaxAnchor).toBe(0);
    expect(softwareTech.exciseTaxAnchor).toBe(0);

    // Brick-and-mortar retail vs e-commerce retail
    const brickRetail = assessSectorUniversalTaxes({
      countryId: "US",
      sectorType: "retail",
      methodId: "brick_mortar",
      hourlyRevenueAnchor: 10_000_000,
      sectorTaxableProfitAnchor: 1_000_000,
      isStateOwned: false,
      rates: allRates,
    });
    const ecomRetail = assessSectorUniversalTaxes({
      countryId: "US",
      sectorType: "retail",
      methodId: "ecommerce",
      hourlyRevenueAnchor: 10_000_000,
      sectorTaxableProfitAnchor: 1_000_000,
      isStateOwned: false,
      rates: allRates,
    });
    expect(brickRetail.digitalServicesTaxAnchor).toBe(0);
    expect(ecomRetail.digitalServicesTaxAnchor).toBeCloseTo(200_000, 4);
    expect(brickRetail.exciseTaxAnchor).toBeCloseTo(150_000, 4);

    // Financial sector: pays Stamp Duty and Bank Levy, $0 carbon/excise/DST
    const finance = assessSectorUniversalTaxes({
      countryId: "UK",
      sectorType: "financial",
      methodId: "traditional_banking",
      hourlyRevenueAnchor: 10_000_000,
      sectorTaxableProfitAnchor: 2_000_000,
      isStateOwned: false,
      rates: allRates,
    });
    expect(finance.stampDutyTaxAnchor).toBeCloseTo(75_000, 4); // 10M * 0.75 * 1%
    expect(finance.bankLevyTaxAnchor).toBeCloseTo(200_000, 4); // 10M * 4.0 * 0.5%
    expect(finance.carbonTaxAnchor).toBe(0);
  });

  it("exempts State-Owned Enterprises and enforces bank-cash solvency cap on chartered banks", () => {
    const soe = assessSectorUniversalTaxes({
      countryId: "CN",
      sectorType: "energy",
      methodId: "standard",
      hourlyRevenueAnchor: 50_000_000,
      sectorTaxableProfitAnchor: 10_000_000,
      isStateOwned: true,
      rates: {
        exciseDuty: 15,
        carbonTax: 25,
        resourceWindfallTax: 30,
        digitalServicesTax: 10,
        stampDuty: 2,
        bankLevy: 2,
      },
    });
    expect(soe.totalTaxAnchor).toBe(0);
    expect(soe.items).toHaveLength(0);

    // Healthy bank pays full per-turn levy
    const healthyBank = assessCharteredBankLevy({
      totalLiabilitiesLocal: 48_000_000_000,
      bankCashLocal: 5_000_000_000,
      bankLevyRatePct: 1.0,
      turnsPerYear: 48,
    });
    expect(healthyBank.levyLocal).toBeCloseTo(10_000_000, 4);
    expect(healthyBank.coveredBasePerTurnLocal).toBeCloseTo(1_000_000_000, 4);

    // Distressed bank is capped at 25% of cash on hand
    const distressedBank = assessCharteredBankLevy({
      totalLiabilitiesLocal: 48_000_000_000,
      bankCashLocal: 8_000_000,
      bankLevyRatePct: 1.0,
      turnsPerYear: 48,
    });
    expect(distressedBank.levyLocal).toBeCloseTo(2_000_000, 4);

    expect(
      assessStockTradeStampDuty({ grossTradeValueLocal: 1_000_000, stampDutyRatePct: 0.5 })
    ).toBeCloseTo(5_000, 4);
  });
});
