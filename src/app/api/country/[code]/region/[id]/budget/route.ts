import { resolveAppropriationsStartTurn } from "@/lib/appropriations/runtimeFlag";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
// GET /api/country/[code]/region/[id]/budget — Return the budget breakdown for a region/state
// Auth: requireAuth
// Errors: 401, 404
//
// **Currency (v0.2.6):** State/regional budgets inherit their parent country's
// currency. Response includes `currencyCode` (resolved from countryId) so the
// client can format every money field without re-deriving. Same code applies
// to the regional branch (UK councils, JP prefectures).
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import {
  COUNTRY_CONFIGS,
  getCountryConfig,
  isParliamentarySystem,
  type CountryId,
} from "@/lib/constants/countries";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { normalizeStateSpending, SECTOR_SUBSIDIES_SPENDING_KEY } from "@/lib/budget/spending";
import { computeRegionalSpendingByCategory } from "@/lib/budget/regionalSpending";
import { buildRegionalRevenueShape } from "@/lib/countries/rules/regionalRevenueShape";
import { calculateFiscalYear } from "@/lib/budget/fiscalYear";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type { Document } from "mongodb";
import { statesCollection } from "@/lib/db/repositories/states";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { loadFormulaGrantBreakdown } from "@/lib/budget/grants";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    const config = getCountryConfig(countryId);
    if (!config) {
      return errorResponse(404, "Invalid country code");
    }

    const stateId = id;
    const db = await getDb();

    const parentBudget = await federalBudgetCollection(db).findOne(
      { countryId },
      { projection: { currencyCode: 1, countryId: 1 } }
    );
    const currencyCode = resolveCountryCurrencyCode(parentBudget ?? { countryId });

    // Parliamentary countries use the regionalBudgets collection
    if (isParliamentarySystem(config)) {
      return serveRegionalBudget(
        db,
        stateId,
        countryId,
        config.centralGovernmentLabel,
        currencyCode
      );
    }

    // Presidential countries (US) use stateBudgets
    return serveStateBudget(db, stateId, countryId, config.centralGovernmentLabel, currencyCode);
  } catch (error) {
    return handleRouteError(error);
  }
}

/** Tax type IDs excluded from spending calculations per country */
const TAX_TYPE_IDS_BY_COUNTRY: Record<string, Set<string>> = {
  UK: new Set(["uk_council_tax", "uk_business_rates"]),
  JP: new Set(["jp_resident_tax", "jp_fixed_asset_tax"]),
  DE: new Set(["de_income_tax_rate", "de_vat_rate"]),
};

/** Serve parliamentary-style regional budget from the regionalBudgets collection */
async function serveRegionalBudget(
  db: Awaited<ReturnType<typeof import("@/lib/mongodb").getDb>>,
  stateId: string,
  countryId: CountryId,
  grantLabel: string,
  currencyCode: ReturnType<typeof resolveCountryCurrencyCode>
) {
  const gameState = await gameStateCollection<Document>(db).findOne(
    { _id: "current" } as Record<string, unknown>,
    {
      projection: { currentTurn: 1, currentYear: 1 },
    }
  );
  const liveFiscalYear = calculateFiscalYear(
    (gameState as { currentYear?: number } | null)?.currentYear ?? 2020,
    (gameState as { currentTurn?: number } | null)?.currentTurn ?? 1
  );

  const regionalBudget = await regionalBudgetsCollection(db).findOne({ _id: stateId, countryId });

  if (!regionalBudget) {
    let fallbackStateBudget = await stateBudgetsCollection(db).findOne({
      _id: stateId,
      countryId,
    });
    if (!fallbackStateBudget) {
      const state = await statesCollection(db).findOne(
        { _id: stateId, countryId },
        { projection: { _id: 1, countryId: 1, population: 1, gdp: 1 } }
      );
      if (state) {
        const { generateStateBudgets } = await import("@/lib/seeds/reference/budgets");
        fallbackStateBudget =
          generateStateBudgets([
            {
              id: state._id,
              population: state.population,
              gdp: state.gdp,
              countryId: state.countryId,
            },
          ])[0] ?? null;
      }
    }
    if (!fallbackStateBudget) {
      return errorResponse(404, "Regional budget not found");
    }

    const enactedLaws = await enactedLawsCollection(db)
      .find({ scope: "state", stateId, countryId, repealedAt: { $exists: false } })
      .toArray();

    return NextResponse.json({
      ...((await resolveAppropriationsStartTurn(db)) !== null
        ? { supplyDocketAvailable: true }
        : {}),
      budget: {
        ...fallbackStateBudget,
        fiscalYear: liveFiscalYear,
        spending: normalizeStateSpending(fallbackStateBudget.spending),
      },
      enactedLaws,
      grantBreakdown: [
        {
          program: grantLabel,
          amount: fallbackStateBudget.revenue.federalGrants ?? 0,
        },
      ],
      currencyCode,
    });
  }

  // Fetch state for the region's fiscal base (population + GDP)
  const state = await statesCollection(db).findOne(
    { _id: stateId, countryId },
    { projection: { population: 1, gdp: 1 } }
  );
  const population = state?.population ?? 0;

  // Compute spending by category from enacted regional policies
  const taxTypeIds = TAX_TYPE_IDS_BY_COUNTRY[countryId] ?? new Set();
  const regionPolicies = await statePoliciesCollection(db)
    .find({ stateId, scope: "state" })
    .toArray();

  const spendingPolicies = regionPolicies.filter((p) => !taxTypeIds.has(p.legislationTypeId));

  // Fetch legislation types to look up policyDomain and annualCostPerCapita
  // (legacy policies only — v2 laws price through the shared cost engine).
  const legTypeIds = spendingPolicies.map((p) => p.legislationTypeId);
  const legTypes = await legislationTypesCollection(db)
    .find(
      { _id: { $in: legTypeIds } },
      {
        projection: {
          _id: 1,
          policyDomain: 1,
          "policyOptions.id": 1,
          "policyOptions.annualCostPerCapita": 1,
          "policyOptions.costModelV2": 1,
        },
      }
    )
    .toArray();

  const byCategory = computeRegionalSpendingByCategory({
    policies: spendingPolicies,
    legTypes,
    countryId,
    regionGdp: (state?.gdp ?? 0) * 1_000_000,
    regionPopulation: population,
  });
  byCategory[SECTOR_SUBSIDIES_SPENDING_KEY] = regionalBudget.subsidyCosts ?? 0;

  const unlistedSpending =
    regionalBudget.enactedBillCosts -
    Object.values(byCategory).reduce((sum, value) => sum + value, 0);
  if (Math.abs(unlistedSpending) > 0.01) byCategory.otherAuthorizedSpending = unlistedSpending;
  const spendingTotal = regionalBudget.enactedBillCosts + (regionalBudget.interestPayments ?? 0);

  // Per-country revenue view of the shared regionalBudgets document.
  const { revenue, grantAmount } = buildRegionalRevenueShape(regionalBudget);

  const budget = {
    _id: stateId,
    stateId,
    fiscalYear: liveFiscalYear,
    revenue,
    taxRates: {},
    taxBases: {},
    financing: regionalBudget.financing,
    spending: {
      byCategory,
      interestPayments: regionalBudget.interestPayments ?? 0,
      total: spendingTotal,
    },
    balance: regionalBudget.financing?.cash ?? 0,
    surplus: regionalBudget.surplus,
    stateGdp: 0,
    updatedAt: regionalBudget.updatedAt,
  };

  // Fetch enacted regional laws
  const enactedLaws = await enactedLawsCollection(db)
    .find({ scope: "state", stateId, countryId, repealedAt: { $exists: false } })
    .toArray();

  const grantBreakdown = [{ program: grantLabel, amount: grantAmount }];

  return NextResponse.json({
    ...((await resolveAppropriationsStartTurn(db)) !== null ? { supplyDocketAvailable: true } : {}),
    budget,
    enactedLaws,
    grantBreakdown,
    currencyCode,
  });
}

/** Serve US-style state budget from the stateBudgets collection */
async function serveStateBudget(
  db: Awaited<ReturnType<typeof import("@/lib/mongodb").getDb>>,
  stateId: string,
  countryId: CountryId,
  grantLabel: string,
  currencyCode: ReturnType<typeof resolveCountryCurrencyCode>
) {
  const stateBudget = await stateBudgetsCollection(db).findOne({ _id: stateId, countryId });
  if (!stateBudget) {
    return errorResponse(404, "State budget not found");
  }

  const enactedLaws = await enactedLawsCollection(db)
    .find({ scope: "state", stateId, repealedAt: { $exists: false } })
    .toArray();

  const grantBreakdown =
    countryId === COUNTRY_CONFIGS.US.id
      ? await loadFormulaGrantBreakdown(db, stateId, stateBudget.revenue.federalGrants)
      : [{ program: grantLabel, amount: stateBudget.revenue.federalGrants }];
  const spending = normalizeStateSpending(stateBudget.spending);
  const balance = stateBudget.revenue.total - spending.total;

  return NextResponse.json({
    ...((await resolveAppropriationsStartTurn(db)) !== null ? { supplyDocketAvailable: true } : {}),
    budget: {
      ...stateBudget,
      spending,
      balance: stateBudget.balance,
      surplus: balance,
    },
    enactedLaws,
    grantBreakdown,
    ...(countryId === COUNTRY_CONFIGS.US.id
      ? {
          grantBreakdownBasis: "current-formula-estimate",
          grantBreakdownNote:
            "Estimated program split using current formula weights, scaled to the booked grant total.",
        }
      : {}),
    grantLabel,
    currencyCode,
  });
}
