import { describe, it, expect } from "vitest";
import { incomeTaxRevenue } from "./incomeTaxTiers";
import {
  CAPITAL_GAINS_BRACKET_CARVE_OUT,
  UNIVERSAL_TAX_KEYS,
  effectiveCapitalGainsRatePct,
  effectiveCorporateExciseRatePct,
  isLegacyIeExciseMultiplier,
  nettedUniversalTaxRevenue,
  ordinaryIncomeTaxRevenue,
  splitPersonalTaxBases,
  tieredCapitalGainsTaxRevenue,
  universalTaxDescription,
  universalTaxDisplayLabel,
  universalTaxProxyBase,
} from "./universalTaxes";

describe("universalTaxes pure rules", () => {
  describe("budget-neutral capital gains carve-out", () => {
    it("matches legacy incomeTaxRevenue to the cent when CG rates equal ordinary income rates", () => {
      const taxableIncome = 9_450_000_000_000;
      const shares = { low: 0.145, middle: 0.455, high: 0.4 };
      const rates = {
        incomeTax: 22,
        incomeTaxLow: 12,
        incomeTaxMiddle: 22,
        incomeTaxHigh: 37,
        capitalGainsTaxLow: 12,
        capitalGainsTaxMiddle: 22,
        capitalGainsTaxHigh: 37,
      };
      const legacy = incomeTaxRevenue(taxableIncome, rates, shares);
      const ordinary = ordinaryIncomeTaxRevenue(taxableIncome, rates, shares);
      const capGains = tieredCapitalGainsTaxRevenue(taxableIncome, rates, shares);
      expect(ordinary + capGains).toBeCloseTo(legacy, 4);
      expect(capGains).toBeGreaterThan(200_000_000_000);
    });

    it("concentrates realized capital gains in the upper bracket and moves revenue when sliders change", () => {
      const split = splitPersonalTaxBases(10_000_000_000_000, {
        low: 0.15,
        middle: 0.45,
        high: 0.4,
      });
      expect(split.totalOrdinaryBase + split.totalCapitalGainsBase).toBeCloseTo(
        10_000_000_000_000,
        4
      );
      expect(split.capitalGainsHigh / split.totalCapitalGainsBase).toBeGreaterThan(0.6);
      expect(CAPITAL_GAINS_BRACKET_CARVE_OUT.high).toBe(0.2);

      const baseRates = {
        incomeTax: 20,
        capitalGainsTaxLow: 0,
        capitalGainsTaxMiddle: 15,
        capitalGainsTaxHigh: 20,
      };
      const raisedRates = { ...baseRates, capitalGainsTaxHigh: 35 };
      const baseCg = tieredCapitalGainsTaxRevenue(10_000_000_000_000, baseRates, {
        low: 0.15,
        middle: 0.45,
        high: 0.4,
      });
      const raisedCg = tieredCapitalGainsTaxRevenue(10_000_000_000_000, raisedRates, {
        low: 0.15,
        middle: 0.45,
        high: 0.4,
      });
      // +15pp on $800B high-bracket capital gains base = +$120B
      expect(raisedCg - baseCg).toBeCloseTo(120_000_000_000, 2);
      expect(
        effectiveCapitalGainsRatePct(10_000_000_000_000, raisedRates, {
          low: 0.15,
          middle: 0.45,
          high: 0.4,
        })
      ).toBeGreaterThan(25);
    });
  });

  describe("real + background economy netting", () => {
    it("guarantees zero double-counting when real corporate base sits inside the GDP proxy", () => {
      const proxyBase = 1_000_000_000_000;
      const ratePct = 10;
      const realBase = 250_000_000_000;
      const realReceipts = realBase * (ratePct / 100);

      const netted = nettedUniversalTaxRevenue({
        proxyBaseLocal: proxyBase,
        ratePct,
        annualizedRealReceiptsLocal: realReceipts,
        annualizedCoveredBaseLocal: realBase,
      });
      expect(netted.backgroundBaseLocal).toBe(750_000_000_000);
      expect(netted.backgroundReceiptsLocal).toBeCloseTo(75_000_000_000, 4);
      expect(netted.realReceiptsLocal).toBeCloseTo(25_000_000_000, 4);
      expect(netted.totalReceiptsLocal).toBeCloseTo(100_000_000_000, 4);
      expect(netted.realReceiptsLocal + netted.backgroundReceiptsLocal).toBeCloseTo(
        netted.totalReceiptsLocal,
        4
      );
    });

    it("reduces total Carbon Tax receipts when real power plants decarbonize to Solar/Wind/Nuclear", () => {
      const proxyBase = 1_000_000_000_000;
      const ratePct = 10;
      const realCoveredBase = 250_000_000_000;

      // Fossil corp pays full 10% on its $250B carbon slice -> total $100B
      const fossilWorld = nettedUniversalTaxRevenue({
        proxyBaseLocal: proxyBase,
        ratePct,
        annualizedRealReceiptsLocal: 25_000_000_000,
        annualizedCoveredBaseLocal: realCoveredBase,
      });
      // Solar corp covers the exact same $250B energy slice of GDP, but emits 0 -> pays $0!
      const solarWorld = nettedUniversalTaxRevenue({
        proxyBaseLocal: proxyBase,
        ratePct,
        annualizedRealReceiptsLocal: 0,
        annualizedCoveredBaseLocal: realCoveredBase,
      });

      expect(fossilWorld.totalReceiptsLocal).toBeCloseTo(100_000_000_000, 4);
      expect(solarWorld.totalReceiptsLocal).toBeCloseTo(75_000_000_000, 4);
      expect(solarWorld.realReceiptsLocal).toBe(0);
    });

    it("clamps background base at zero when real corporate base exceeds GDP proxy", () => {
      const netted = nettedUniversalTaxRevenue({
        proxyBaseLocal: 100_000_000,
        ratePct: 10,
        annualizedRealReceiptsLocal: 25_000_000,
        annualizedCoveredBaseLocal: 250_000_000,
      });
      expect(netted.backgroundBaseLocal).toBe(0);
      expect(netted.backgroundReceiptsLocal).toBe(0);
      expect(netted.totalReceiptsLocal).toBe(25_000_000);
    });
  });

  describe("cross-nation calibration and cosmetic labels", () => {
    it("preserves legacy CN stampDuty (2% GDP) and IE exciseDuty multiplier (1.5% GDP)", () => {
      expect(universalTaxProxyBase("stampDuty", 100_000_000_000, "CN")).toBe(2_000_000_000);
      expect(universalTaxProxyBase("stampDuty", 100_000_000_000, "US")).toBe(12_000_000_000);

      expect(isLegacyIeExciseMultiplier("IE", 100)).toBe(true);
      expect(isLegacyIeExciseMultiplier("US", 100)).toBe(false);
      expect(universalTaxProxyBase("exciseDuty", 500_000_000_000, "IE", 100)).toBe(7_500_000_000);
      expect(effectiveCorporateExciseRatePct("IE", 100)).toBe(10);
      expect(effectiveCorporateExciseRatePct("US", 12)).toBe(12);
    });

    it("provides clean labels and descriptions with zero em/en dashes across countries", () => {
      const countries = ["US", "UK", "DE", "JP", "FR", "CN", "IE", "CA", "AU", "RU", "BR", "SE"];
      for (const country of countries) {
        for (const key of UNIVERSAL_TAX_KEYS) {
          const label = universalTaxDisplayLabel(country, key);
          const desc = universalTaxDescription(key);
          expect(label.length).toBeGreaterThan(3);
          expect(label).not.toMatch(/[—–]/);
          expect(desc).not.toMatch(/[—–]/);
        }
      }
      expect(universalTaxDisplayLabel("DE", "carbonTax")).toContain("CO2");
      expect(universalTaxDisplayLabel("UK", "estateTax")).toContain("Inheritance");
      expect(universalTaxDisplayLabel("FR", "carbonTax")).toContain("Taxe carbone");
    });
  });
});
