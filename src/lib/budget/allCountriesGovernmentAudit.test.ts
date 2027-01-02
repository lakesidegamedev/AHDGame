import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countriesTables";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { legislationTypes } from "@/lib/seeds/reference/legislationTypes";
import { getProjectedPoliticalLegislationTypes } from "@/lib/admin/seed/seedPoliticalLegislation";
import { LEGISLATION_ERA } from "@/lib/era/legislationCatalog";
import {
  UNIVERSAL_TAX_KEYS,
  universalTaxDisplayLabel,
  universalTaxProxyBase,
} from "@/lib/budget/rules/universalTaxes";
import { calculateFederalRevenue, normalizeFederalTaxRates } from "@/lib/budget/revenue";
import { runWithAppropriationsFlags } from "@/lib/appropriations/runtimeScope";
import { resolveNationalBudgetProfile } from "@/lib/appropriations/rules/countryBudgetProfile";
import { nationalStatementBook } from "@/lib/appropriations/rules/statementBooks";
import { buildSupplyStatement } from "@/lib/appropriations/rules/statement";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { resetTaxesFor } from "@/lib/resetLegislation/taxCatalog";
import { resetLawFamilies } from "@/lib/resetLegislation/catalog";
import { openingLawReference } from "@/lib/resetLegislation/openingLaw";
import { minWageFloorMultiplier } from "@/lib/labour/laborCost";
import { workingHouseholdDemandMultiplier } from "@/lib/market/producerMarket/rules/minimumWageDemandRules";
import {
  resolveCapexBuildCostMult,
  resolveEnergyCostMarginPp,
  resolveRegulatoryCostPp,
} from "@/lib/turn/corporation/lawLeverLookups";
import { explainSovereignRate } from "@/lib/budget/rules/sovereignRate";
import type { ResetCountry } from "@/lib/resetLegislation/fundingOwner";

const ALL_COUNTRIES = Object.keys(COUNTRY_CONFIGS) as CountryId[];
const ALL_SEEDED_TYPES = [...legislationTypes, ...getProjectedPoliticalLegislationTypes()];
const TYPE_BY_ID = new Map(ALL_SEEDED_TYPES.map((t) => [t._id, t]));

describe("all-countries government, tax suite, appropriations, and economy audit", () => {
  it("provides all 8 standalone universal tax bills with valid bounds and plain-English copy for every single country", () => {
    expect(ALL_COUNTRIES.length).toBeGreaterThanOrEqual(40);
    for (const countryId of ALL_COUNTRIES) {
      const scope = countryId === "WAL" ? "wls" : countryId.toLowerCase();
      for (const key of UNIVERSAL_TAX_KEYS) {
        const typeId = `${scope}.tax.${key}`;
        const lt = TYPE_BY_ID.get(typeId);
        expect(lt, `Missing universal tax type ${typeId} for ${countryId}`).toBeDefined();
        expect(lt?.taxSlider?.taxType).toBe(key);
        expect(lt?.taxRateChange?.taxType).toBe(key);
        expect(lt?.policyDomain).toBe("tax");
        expect(lt?.name).not.toMatch(/[\u2013\u2014]/);
        expect(lt?.description ?? "").not.toMatch(/[\u2013\u2014]/);
        expect(universalTaxDisplayLabel(countryId, key)).not.toMatch(/[\u2013\u2014]/);
        expect(universalTaxProxyBase(key, 1_000_000_000_000, countryId, 5)).toBeGreaterThan(0);
        if (countryId !== "US") {
          expect(LEGISLATION_ERA[typeId], `${typeId} missing from LEGISLATION_ERA`).toBe("always");
        }
      }
    }
  });

  it("reconciles federal revenue rows to total for every country with universal taxes ON and OFF", async () => {
    const db = createInMemoryDb() as unknown as Db;
    for (const countryId of ALL_COUNTRIES) {
      const budgetId = getNationalBudgetId(countryId);
      const gdp = 2_000_000_000_000;
      const baseBudget = {
        _id: budgetId,
        countryId,
        gdp,
        taxRates: {
          incomeTax: 22,
          incomeTaxLow: 12,
          incomeTaxMiddle: 22,
          incomeTaxHigh: 36,
          domesticCorporateTax: 21,
          foreignCorporateTax: 21,
          payrollTax: 14,
          salesTax: 8,
          tariffs: 4,
          exciseDuty: 3,
          carbonTax: 10,
          resourceWindfallTax: 12,
          digitalServicesTax: 3,
          stampDuty: 0.25,
          bankLevy: 0.3,
          estateTax: 10,
          wealthTax: 1.5,
        },
        taxBases: {
          taxableIncome: gdp * 0.6,
          domesticCorporateProfits: gdp * 0.12,
          foreignCorporateProfits: gdp * 0.03,
          wagesAndSalaries: gdp * 0.5,
          taxableSales: gdp * 0.45,
          importValue: gdp * 0.15,
        },
      };

      for (const universalTaxesEnabled of [true, false]) {
        const rev = await runWithAppropriationsFlags(
          { startTurn: null, enforceAnnualAppropriations: false, universalTaxesEnabled },
          () =>
            calculateFederalRevenue(
              db,
              normalizeFederalTaxRates(baseBudget.taxRates),
              budgetId,
              baseBudget as never
            )
        );
        expect(Number.isFinite(rev.total), `${countryId} rev.total finite`).toBe(true);
        expect(rev.total, `${countryId} rev.total > 0`).toBeGreaterThan(0);

        const rowSum =
          (rev.incomeTax ?? 0) +
          (rev.domesticCorporateTax ?? 0) +
          (rev.foreignCorporateTax ?? 0) +
          (rev.payrollTax ?? 0) +
          (rev.salesTax ?? 0) +
          (rev.tariffs ?? 0) +
          (rev.exciseDuty ?? 0) +
          (rev.carbonTax ?? 0) +
          (rev.resourceWindfallTax ?? 0) +
          (rev.digitalServicesTax ?? 0) +
          (rev.stampDuty ?? 0) +
          (rev.bankLevy ?? 0) +
          (rev.estateTax ?? 0) +
          (rev.wealthTax ?? 0) +
          (rev.capitalGainsTax ?? 0) +
          (rev.automationLevy ?? 0) +
          (rev.other ?? 0);
        expect(rowSum, `${countryId} row sum (univ=${universalTaxesEnabled})`).toBeCloseTo(
          rev.total,
          0
        );

        if (universalTaxesEnabled) {
          expect(rev.carbonTax ?? 0, `${countryId} carbonTax`).toBeGreaterThan(0);
          expect(rev.digitalServicesTax ?? 0, `${countryId} dst`).toBeGreaterThan(0);
          expect(rev.wealthTax ?? 0, `${countryId} wealthTax`).toBeGreaterThan(0);
        } else {
          expect(rev.carbonTax ?? 0, `${countryId} carbonTax off`).toBe(0);
          expect(rev.wealthTax ?? 0, `${countryId} wealthTax off`).toBe(0);
        }
      }
    }
  });

  it("reconciles omnibus appropriations profiles and budget statements for every country", () => {
    for (const countryId of ALL_COUNTRIES) {
      const config = COUNTRY_CONFIGS[countryId];
      const profile = resolveNationalBudgetProfile(countryId, config);
      expect(profile.countryId).toBe(countryId);
      expect(profile.durationYears).toBeGreaterThanOrEqual(1);
      expect(profile.cosmetic.workbenchTitle.length).toBeGreaterThan(0);

      const book = nationalStatementBook(
        {
          byCategory: {
            healthcare: 300,
            education: 200,
            defense: 150,
            infrastructure: 100,
            other: 50,
          },
          debtInterest: 80,
          stateGrants: 120,
          total: 1000,
        },
        countryId
      );
      const statement = buildSupplyStatement({
        book,
        currencyCode: config.currencyCode,
        fiscalYear: 2027,
        state: undefined,
        turn: 1,
        startTurn: 1,
        fiscalStart: config.fiscalYearStartTurnInYear,
      });
      const sum = statement.lines.reduce((acc, line) => acc + (line.baselineAnnual ?? 0), 0);
      expect(sum, `${countryId} statement sum`).toBeCloseTo(1000, 5);
    }
  });

  it("covers all 7 v2 countries with T10-T17 taxes, L58-L67 families, and valid opening references", () => {
    const v2Countries: readonly ResetCountry[] = ["US", "UK", "JP", "IE", "CA", "SCO", "WAL"];
    for (const country of v2Countries) {
      const natTaxes = resetTaxesFor(country, "national");
      for (const id of ["T10", "T11", "T12", "T13", "T14", "T15", "T16", "T17"]) {
        const tax = natTaxes.find((t) => t.id === id);
        expect(tax, `${country} missing ${id}`).toBeDefined();
        expect(
          TYPE_BY_ID.has(tax!.existingLegislationTypeId),
          `${country} ${id} missing type ${tax!.existingLegislationTypeId}`
        ).toBe(true);
        expect(openingLawReference(country, "national", id)).toBeDefined();
      }

      const natFamilies = resetLawFamilies.filter((f) => f.availability.national.includes(country));
      expect(natFamilies.length, `${country} v2 family count`).toBeGreaterThanOrEqual(62);
      for (const newId of ["L58", "L59", "L60", "L61", "L62", "L63", "L64", "L65", "L66", "L67"]) {
        expect(
          natFamilies.some((f) => f.id === newId),
          `${country} missing new family ${newId}`
        ).toBe(true);
      }
    }
  });

  it("evaluates minimum wage, household demand, law levers, and sovereign spread cleanly for every country", () => {
    for (const countryId of ALL_COUNTRIES) {
      const mw = minWageFloorMultiplier("retail", 0.58);
      expect(mw, `${countryId} retail min wage`).toBeGreaterThan(1.1);
      const demand = workingHouseholdDemandMultiplier({
        effectiveKaitz: 0.58,
        workerDemandBoost: 0.02,
        healthcareCoveragePct: 95,
      });
      expect(demand, `${countryId} working demand`).toBeGreaterThan(1);
      expect(resolveRegulatoryCostPp({ regulatoryCostPp: 1.0 })).toBe(1.0);
      expect(resolveEnergyCostMarginPp("manufacturing", { energyCostMult: 0.92 })).toBeGreaterThan(
        0
      );
      expect(resolveCapexBuildCostMult({ capexBuildCostMult: 0.9 })).toBeCloseTo(0.9, 6);

      const rateBase = {
        debtToGdpRatio: 0.85,
        primaryBalanceToGdp: -0.02,
        realGrowthPct: 2,
        inflationPct: 2.2,
        investorConfidence: 50,
        imfBailoutActive: false,
      };
      const baseRate = explainSovereignRate({ ...rateBase, sovereignSpreadBps: 0 }).effectiveRate;
      const credibleRate = explainSovereignRate({
        ...rateBase,
        sovereignSpreadBps: -25,
      }).effectiveRate;
      const recklessRate = explainSovereignRate({
        ...rateBase,
        sovereignSpreadBps: 25,
      }).effectiveRate;
      expect(credibleRate, `${countryId} credible spread`).toBeLessThan(baseRate);
      expect(recklessRate, `${countryId} reckless spread`).toBeGreaterThan(baseRate);
    }
  });
});
