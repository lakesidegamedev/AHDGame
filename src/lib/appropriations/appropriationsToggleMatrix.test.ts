import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  resolveAppropriationsStartTurn,
  resolveUniversalTaxesEnabled,
} from "@/lib/appropriations/runtimeFlag";
import { runWithAppropriationsFlags } from "@/lib/appropriations/runtimeScope";
import { calculateFederalRevenue, normalizeFederalTaxRates } from "@/lib/budget/revenue";
import { validateBillProvisions } from "@/lib/congress/billProposal";
import { enactOmnibusReconciliationPackage } from "@/lib/appropriations/enactOmnibusPackage";
import { nationalStatementBook } from "@/lib/appropriations/rules/statementBooks";
import { buildSupplyStatement } from "@/lib/appropriations/rules/statement";
import { standingSupplyCategory } from "@/lib/appropriations/rules/programFunding";
import { usAppropriationForProgram } from "@/lib/countries/us/appropriations";
import { US_NATIONAL_BUDGET_2027 } from "@/lib/countries/us/data/nationalBudget2027";
import { legislationTypes } from "@/lib/seeds/reference/legislationTypes";
import { getProjectedPoliticalLegislationTypes } from "@/lib/admin/seed/seedPoliticalLegislation";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import type { CountryId } from "@/lib/constants/countries";

function seedUniversalTaxType(id: string) {
  return [...legislationTypes, ...getProjectedPoliticalLegislationTypes()].find(
    (t) => t._id === id
  );
}

describe("appropriations toggle x universal tax suite matrix", () => {
  const MATRIX: ReadonlyArray<{
    label: string;
    appropriationsEnabled: boolean;
    universalTaxesEnabled: boolean;
  }> = [
    {
      label: "appropriations OFF + universal taxes ON (default standalone mode)",
      appropriationsEnabled: false,
      universalTaxesEnabled: true,
    },
    {
      label: "appropriations ON + universal taxes ON (full fiscal + omnibus mode)",
      appropriationsEnabled: true,
      universalTaxesEnabled: true,
    },
    {
      label: "appropriations ON + universal taxes OFF (omnibus only, universal suite off)",
      appropriationsEnabled: true,
      universalTaxesEnabled: false,
    },
    {
      label: "appropriations OFF + universal taxes OFF (minimal core tax mode)",
      appropriationsEnabled: false,
      universalTaxesEnabled: false,
    },
  ];

  it.each(MATRIX)(
    "resolves flags independently and enforces standalone + omnibus behavior under $label",
    async ({ appropriationsEnabled, universalTaxesEnabled }) => {
      const db = createInMemoryDb() as unknown as Db;
      await db.collection("gameState").insertOne({
        _id: "current" as never,
        currentTurn: 10,
        currentYear: 2027,
        startingYear: 2027,
        appropriationsEnabled,
        universalTaxesEnabled,
      });

      const appStart = await resolveAppropriationsStartTurn(db);
      const univActive = await resolveUniversalTaxesEnabled(db);
      expect(appStart !== null).toBe(appropriationsEnabled);
      expect(univActive).toBe(universalTaxesEnabled);

      const testCountries: ReadonlyArray<{ countryId: CountryId; scope: string }> = [
        { countryId: "US", scope: "us" },
        { countryId: "UK", scope: "uk" },
        { countryId: "DE", scope: "de" },
        { countryId: "JP", scope: "jp" },
        { countryId: "FR", scope: "fr" },
        { countryId: "BR", scope: "br" },
      ];

      for (const { countryId, scope } of testCountries) {
        const budgetId = getNationalBudgetId(countryId);
        await db.collection("federalBudget").insertOne({
          _id: budgetId as never,
          countryId,
          currencyCode: "USD",
          gdp: 5_000_000_000_000,
          taxRates: {
            incomeTax: 20,
            incomeTaxLow: 10,
            incomeTaxMiddle: 20,
            incomeTaxHigh: 35,
            domesticCorporateTax: 21,
            foreignCorporateTax: 21,
            payrollTax: 12,
            salesTax: 5,
            tariffs: 3,
            carbonTax: 0,
            bankLevy: 0,
            wealthTax: 0,
          },
          taxBases: {
            taxableIncome: 3_000_000_000_000,
            domesticCorporateProfits: 600_000_000_000,
            foreignCorporateProfits: 150_000_000_000,
            wagesAndSalaries: 2_500_000_000_000,
            taxableSales: 2_000_000_000_000,
            importValue: 500_000_000_000,
          },
          spending: {
            total: 1_000_000_000_000,
            byCategory: { other: 1_000_000_000_000 },
          },
        });
        const carbonLt = seedUniversalTaxType(`${scope}.tax.carbonTax`);
        expect(carbonLt, `missing ${scope}.tax.carbonTax`).toBeDefined();
        await db.collection("legislationTypes").insertOne(carbonLt as never);

        const proposal = await validateBillProvisions(
          db,
          [
            {
              legislationTypeId: `${scope}.tax.carbonTax`,
              proposedRate: 15,
              policyOptionId: "rate:15",
              effectDirection: 1,
            },
          ],
          "tax",
          countryId
        );
        expect(proposal.ok, `${countryId} standalone carbonTax`).toBe(universalTaxesEnabled);
        if (!universalTaxesEnabled && !proposal.ok) {
          expect(proposal.status).toBe(409);
        }

        // Omnibus enactment must also respect universalTaxesEnabled independently of appropriationsEnabled.
        await enactOmnibusReconciliationPackage(
          db,
          countryId,
          { _id: new ObjectId(), title: `${countryId} Omnibus`, countryId },
          {
            kind: "omnibus",
            periodStart: 1,
            durationYears: 4,
            lines: [],
            taxChanges: [{ taxType: "carbonTax", rate: 15 }],
          },
          10
        );
        const updatedBudget = await db
          .collection("federalBudget")
          .findOne({ _id: budgetId as never });
        const expectedCarbonRate = universalTaxesEnabled ? 15 : 0;
        expect(updatedBudget?.taxRates?.carbonTax ?? 0).toBe(expectedCarbonRate);

        // Revenue calculation under the matching runtime scope agrees with the flag.
        const rev = await runWithAppropriationsFlags(
          {
            startTurn: appropriationsEnabled ? 1 : null,
            enforceAnnualAppropriations: appropriationsEnabled,
            universalTaxesEnabled,
          },
          () =>
            calculateFederalRevenue(
              db,
              normalizeFederalTaxRates({
                incomeTax: 20,
                domesticCorporateTax: 21,
                foreignCorporateTax: 21,
                payrollTax: 12,
                salesTax: 5,
                tariffs: 3,
                carbonTax: 15,
                bankLevy: 0.4,
                wealthTax: 1.5,
              }),
              budgetId
            )
        );
        if (universalTaxesEnabled) {
          expect(rev.carbonTax ?? 0).toBeGreaterThan(0);
          expect(rev.wealthTax ?? 0).toBeGreaterThan(0);
        } else {
          expect(rev.carbonTax ?? 0).toBe(0);
          expect(rev.wealthTax ?? 0).toBe(0);
        }
      }
    }
  );

  it("maps and reconciles all US 2027 spending categories and L58-L67 families inside appropriations", () => {
    expect(usAppropriationForProgram("incomeSecurity")).toBe("labor-hhs-education");
    expect(usAppropriationForProgram("veterans")).toBe("milcon-va");
    expect(usAppropriationForProgram("justice")).toBe("commerce-justice-science");
    expect(usAppropriationForProgram("scienceAndEnergy")).toBe("energy-water");
    expect(usAppropriationForProgram("housingAndAgriculture")).toBe("transportation-hud");
    expect(usAppropriationForProgram("foreignAffairs")).toBe("state-foreign-operations");
    expect(standingSupplyCategory("incomeSecurity")).toBe(true);
    expect(standingSupplyCategory("veterans")).toBe(false);

    for (const [familyId, expected] of [
      ["L58", "labor-hhs-education"],
      ["L59", "commerce-justice-science"],
      ["L60", "commerce-justice-science"],
      ["L61", "commerce-justice-science"],
      ["L62", "commerce-justice-science"],
      ["L63", "energy-water"],
      ["L64", "transportation-hud"],
      ["L65", "financial-services"],
      ["L66", "commerce-justice-science"],
      ["L67", "financial-services"],
    ] as const) {
      expect(usAppropriationForProgram(familyId), familyId).toBe(expected);
    }

    const byCategory = US_NATIONAL_BUDGET_2027.baselineSpendingByCategory!;
    const categorySum = Object.values(byCategory).reduce((sum, value) => sum + (value ?? 0), 0);
    const debtInterest =
      US_NATIONAL_BUDGET_2027.debt!.principal * US_NATIONAL_BUDGET_2027.debt!.interestRate;
    const total = categorySum + debtInterest + (US_NATIONAL_BUDGET_2027.baselineStateGrants ?? 0);
    const book = nationalStatementBook(
      {
        byCategory,
        debtInterest,
        stateGrants: US_NATIONAL_BUDGET_2027.baselineStateGrants ?? 0,
        total,
      },
      "US"
    );
    const statement = buildSupplyStatement({
      book,
      currencyCode: "USD",
      fiscalYear: 2027,
      state: undefined,
      turn: 1,
      startTurn: 1,
      fiscalStart: 1,
    });
    const lineSum = statement.lines.reduce((sum, line) => sum + (line.baselineAnnual ?? 0), 0);
    expect(lineSum).toBeCloseTo(total, 0);
    expect(statement.baselineTotal).toBe(total);
    expect(statement.lines.some((line) => line.source === "reconciliation")).toBe(false);
  });
});
