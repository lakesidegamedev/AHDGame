// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import profileMessages from "../../../../messages/en/profile.json";
import { DebtCreditPanel } from "./DebtCreditPanel";
import { MinisterCallouts } from "./MinisterCallouts";
import { SovereignHealthPanel } from "./SovereignHealthPanel";
import { DefenseFundingNote } from "./DefenseFundingNote";
import { FiscalMechanicsNote } from "./FiscalMechanicsNote";
import { BudgetDisplay } from "../BudgetDisplay";
import { TaxRateSliderControl } from "@/components/legislation/TaxRateSliderControl";
import { PolicyEffectIndicators } from "@/components/legislation/PolicyEffectIndicators";
import { LiveFiscalImpactPreviewPanel } from "@/components/legislation/LiveFiscalImpactPreviewPanel";
import { calculateLiveFiscalImpactPreview } from "@/lib/legislature/rules/fiscalImpactPreview";
import { StatuteBook } from "@/app/country/[code]/policy/components/StatuteBook";
import { PolicyMasthead } from "@/app/country/[code]/policy/components/PolicyMasthead";

vi.mock("@/hooks/useWorldFlags", () => ({
  useWorldFlags: () => ({ currentYear: 2027, loaded: true, preset: "2027-default" }),
}));

afterEach(cleanup);

const TOUCHED_UI_FILES = [
  "src/app/country/[code]/budget/NationalBudgetClient.tsx",
  "src/components/budget/treasury/fiscalColors.ts",
  "src/components/budget/treasury/primitives.tsx",
  "src/components/budget/treasury/BudgetBreakdownPanel.tsx",
  "src/components/budget/treasury/DebtCreditPanel.tsx",
  "src/components/budget/treasury/MinisterCallouts.tsx",
  "src/components/budget/treasury/SovereignBuybackPanel.tsx",
  "src/components/budget/treasury/SovereignHealthPanel.tsx",
  "src/components/budget/treasury/DefenseFundingNote.tsx",
  "src/components/budget/treasury/FiscalMechanicsNote.tsx",
  "src/components/budget/BudgetDisplay.tsx",
  "src/components/budget/StateBudgetSection.tsx",
  "src/components/legislation/GuidedLegislationModal.view.tsx",
  "src/components/legislation/PolicyEffectIndicators.tsx",
  "src/components/legislation/TaxRateSliderControl.tsx",
  "src/components/legislation/LiveFiscalImpactPreviewPanel.tsx",
  "src/app/country/[code]/policy/components/StatuteBook.tsx",
  "src/app/country/[code]/policy/components/PolicyMasthead.tsx",
];

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("UI unification color & copy hygiene", () => {
  it("keeps zero hardcoded hex/rgb/hsl color literals across touched budget, policy, and legislation UI files", () => {
    const colorLiteral = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/;
    const offenders = TOUCHED_UI_FILES.filter((rel) =>
      colorLiteral.test(stripComments(readFileSync(join(process.cwd(), rel), "utf8")))
    );
    expect(offenders).toEqual([]);
  });

  it("removes loud rainbow palette classes from BudgetDisplay", () => {
    const src = readFileSync(
      join(process.cwd(), "src/components/budget/BudgetDisplay.tsx"),
      "utf8"
    );
    expect(src).not.toMatch(
      /bg-(?:blue|amber|teal|cyan|violet|orange|sky|rose|pink|fuchsia|purple|lime|emerald|yellow|slate)-\d{3}/
    );
  });

  it("renders zero em dashes or en dashes across touched budget, policy, and legislation components", () => {
    const renders = [
      render(
        <DebtCreditPanel
          sym="$"
          principal={1_000_000}
          interestRate={0.05}
          debtInterest={50_000}
          ceiling={2_000_000}
          ceilingLabel="Debt Ceiling"
          debtToGdp={0.9}
          ratioGdp={1_100_000}
          rating="A"
          trend={[80, 85, 90]}
          trendRange="FY2024 to FY2026"
          compare
          prevDebtToGdp={0.9}
        />
      ),
      render(
        <MinisterCallouts
          inputs={{
            sym: "$",
            revenueTotal: 1_000,
            spendingTotal: 1_100,
            gdp: 5_000,
            debtPrincipal: 4_000,
            debtCeiling: 6_000,
            ceilingLabel: "Debt Ceiling",
            gdpGrowth: 2,
            inflationRate: 2,
          }}
          subtitle="United States federal finances"
          fiscalYear={2027}
        />
      ),
      render(
        <SovereignHealthPanel
          sym="$"
          sovereign={{
            state: "normal",
            demandRatio: null,
            failedAuctions: 0,
            marketAccess: "Open",
            marketAccessUntilTurn: null,
            ceilingUseRatio: null,
            ceilingHeadroom: null,
            ceilingHeadroomYears: null,
            ceilingStatus: "clear",
            consolidation: null,
          }}
        />
      ),
      render(
        <DefenseFundingNote
          sym="$"
          funding={{
            lineAnnual: 100,
            accrualPerTurn: 10,
            upkeepPerTurn: 10,
            shortfallPerTurn: 0,
            treasuryDrawPerTurn: 0,
            potChangePerTurn: 0,
            potBalance: null,
            arrearsRatio: 0,
            unitCount: 5,
          }}
        />
      ),
      render(
        <FiscalMechanicsNote
          sym="$"
          debtPrincipal={1_000}
          rawGdp={2_000}
          smoothedGdp={2_100}
          revenue={400}
          spending={450}
          debtInterest={60}
        />
      ),
      render(
        <NextIntlClientProvider locale="en" messages={profileMessages}>
          <BudgetDisplay
            budget={
              {
                _id: "federal",
                countryId: "US",
                fiscalYear: 2027,
                revenue: {
                  incomeTax: 100,
                  domesticCorporateTax: 50,
                  foreignCorporateTax: 20,
                  payrollTax: 40,
                  tariffs: 10,
                  salesTax: 0,
                  healthcareIncome: 0,
                  other: 10,
                  total: 230,
                },
                taxRates: {
                  incomeTax: 20,
                  domesticCorporateTax: 21,
                  foreignCorporateTax: 21,
                  payrollTax: 15,
                  tariffs: 5,
                  salesTax: 0,
                },
                taxBases: {
                  taxableIncome: 500,
                  domesticCorporateProfits: 250,
                  foreignCorporateProfits: 100,
                  wagesAndSalaries: 300,
                  importValue: 200,
                  taxableSales: 0,
                },
                economicFactors: {
                  gdpGrowth: 2.1,
                  wageGrowth: 2.4,
                  inflationRate: 2.0,
                  tradeGrowth: 1.5,
                  lastUpdated: new Date(0),
                },
                spending: {
                  byCategory: { incomeSecurity: 80, scienceAndEnergy: 70, other: 50 },
                  stateGrants: 20,
                  debtInterest: 30,
                  total: 250,
                },
                debt: {
                  principal: 1_000,
                  interestRate: 0.04,
                  ceiling: 2_000,
                  ceilingLastRaisedYear: 2026,
                },
                surplus: -20,
                gdp: 1_200,
                debtToGdpRatio: 0.83,
                creditRating: "AA",
                treasuryBalance: -1_000,
              } as never
            }
            primeRate={4.5}
            turnsUntilFY={12}
            scope="national"
            title="Federal budget"
          />
        </NextIntlClientProvider>
      ),
      render(
        <TaxRateSliderControl
          slider={{
            minRate: 0,
            maxRate: 50,
            step: 0.5,
            baselineRate: 20,
            currentRate: 20,
            waypoints: [{ rate: 20, label: "Standard" }],
            revenueDeltaPerPoint: 10_000_000,
          }}
          proposedRate={20}
          currencyCode="USD"
          onChange={() => {}}
        />
      ),
      render(
        <PolicyEffectIndicators
          effectDirection={1}
          effectTargetsWeighted={[
            { metricCategoryId: "economic", metricId: "gdpGrowth", weight: 1 },
            { metricCategoryId: "economic", metricId: "povertyRate", weight: -1 },
          ]}
          bucketApprovals={{ "economic:working_class": 6 }}
        />
      ),
      render(
        <LiveFiscalImpactPreviewPanel
          preview={calculateLiveFiscalImpactPreview({
            baseline: {
              gdp: 10_000_000_000,
              annualRevenue: 2_000_000_000,
              annualSpending: 2_400_000_000,
              debtPrincipal: 9_800_000_000,
              debtCeiling: 10_000_000_000,
            },
            taxProposals: [
              {
                id: "income",
                label: "Income Tax",
                taxKey: "incomeTax",
                currentRate: 20,
                proposedRate: 22,
                revenueDeltaPerPoint: 40_000_000,
              },
            ],
          })}
          currencyCode="USD"
        />
      ),
      render(
        <StatuteBook
          countryId="US"
          domains={[
            {
              domain: "education",
              axes: { economic: 0, social: 0, lawCount: 1, economicCount: 0, socialCount: 0 },
              records: [
                {
                  legislationTypeId: "schools",
                  name: "Public Schools Act",
                  policyDomain: "education",
                  policyOptionName: "Universal Funding",
                  nationalOnly: false,
                  hasEconomic: false,
                  hasSocial: false,
                  economic: 0,
                  social: 0,
                  metricEffects: [],
                  weightedEffects: [],
                },
              ],
            },
          ]}
          record={null}
          homeStateMetricBase={null}
        />
      ),
      render(
        <PolicyMasthead
          countryId="US"
          statuteCount={5}
          titleCount={2}
          lastEnactedStamp={null}
          axes={null}
          view="code"
          onViewChange={() => {}}
        />
      ),
    ];

    for (const view of renders) {
      expect(view.container.textContent).not.toMatch(/[—–]/);
    }
  });
});
