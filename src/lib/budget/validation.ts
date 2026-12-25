/**
 * Budget validation (spending caps, debt ceiling, insufficient funds).
 *
 * **Currency (v0.2.6):** Compares bill cost → budget balance/revenue/spending
 * all within a single country's currency. `calculatePolicyOptionAnnualCost`
 * returns the same country-local currency as the budget it's validated against,
 * so `<=` / `>=` comparisons remain meaningful. No cross-country checks.
 */
import type { Db } from "mongodb";
import { effectiveBorrowingLimit } from "@/lib/budget/borrowingLimit";
import { COST_INCOME_ANCHORS } from "@/lib/politicalLegislation/costAnchors";
import { countryFiscalBase, regionFiscalBase } from "@/lib/politicalLegislation/fiscalBase";
import type { Bill } from "@/lib/db/types/legislation";
import { isPolicyProvision } from "@/lib/db/types/legislation";
import { earmarkTotalLocal } from "@/lib/appropriations/rules/earmarkRiders";
import {
  COUNTRY_CONFIGS,
  getCountryConfig,
  isParliamentarySystem,
  type CountryId,
} from "@/lib/constants/countries";
import {
  calculatePolicyOptionAnnualCost,
  getSelectedPolicyOption,
  type BudgetCostContext,
} from "./costs";
import { resolveProvisionFiscal } from "@/lib/legislature/provisionEnrichment/fiscal";
import { resolveNationalGdpPerCapita, resolveNationalMedianIncome } from "./spending";
import { getEraContext } from "@/lib/era/context";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { statesCollection } from "@/lib/db/repositories/states";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";

/** Era year for the cost basis; defensive so a mock db (no gameState) ⇒ flag off. */
async function resolveEraYear(db: Db): Promise<number | null> {
  try {
    return (await getEraContext(db)).year;
  } catch {
    return null;
  }
}

export interface BudgetValidationResult {
  allowed: boolean;
  error?: "INSUFFICIENT_FUNDS" | "DEBT_CEILING_EXCEEDED";
  warning?: "DEBT_CEILING_EXCEEDED" | "HIGH_DEBT";
  costAmount: number;
  newTotalSpending: number;
  newBalance?: number;
  newDebt?: number;
  shortfall?: number;
}

function getBillSelections(
  bill: Pick<Bill, "legislationTypeId" | "effectDirection" | "provisions">
) {
  if (bill.provisions?.length) {
    return bill.provisions.filter(isPolicyProvision).map((provision) => ({
      legislationTypeId: provision.legislationTypeId,
      policyOptionId: provision.policyOptionId,
      effectDirection: provision.effectDirection,
    }));
  }

  if (bill.legislationTypeId && bill.effectDirection != null) {
    return [
      {
        legislationTypeId: bill.legislationTypeId,
        effectDirection: bill.effectDirection,
      },
    ];
  }

  return [];
}

async function getCountryPopulation(db: Db, countryId: CountryId): Promise<number> {
  const states = await statesCollection(db).find({ countryId }).toArray();
  return states.reduce((sum, state) => sum + (state.population ?? 0), 0);
}

async function calculateBillAnnualCost(
  db: Db,
  bill: Pick<Bill, "legislationTypeId" | "effectDirection" | "provisions" | "earmarkRiders">,
  context: BudgetCostContext
): Promise<number> {
  const earmarkDelta = earmarkTotalLocal(bill.earmarkRiders);
  const resetLawDelta = (bill.provisions ?? []).reduce(
    (sum, provision) =>
      provision.type === "reset_law" ? sum + provision.annualAllocationDeltaSnapshot : sum,
    0
  );
  const selections = getBillSelections(bill);
  if (selections.length === 0) return resetLawDelta + earmarkDelta;

  const legislationTypeIds = [
    ...new Set(selections.map((selection) => selection.legislationTypeId)),
  ];
  const legislationTypes = await legislationTypesCollection(db)
    .find({ _id: { $in: legislationTypeIds } })
    .toArray();
  const legislationTypeMap = new Map(
    legislationTypes.map((legislationType) => [legislationType._id, legislationType])
  );

  return (
    resetLawDelta +
    earmarkDelta +
    selections.reduce((total, selection) => {
      const legislationType = legislationTypeMap.get(selection.legislationTypeId);
      if (!legislationType) return total;

      const selectedPolicyOption = getSelectedPolicyOption(legislationType, selection);
      const formulaCost = calculatePolicyOptionAnnualCost(
        selectedPolicyOption,
        context,
        legislationType._id
      );
      const legacyCost = (legislationType.budgetCost || 0) * (context.budgetCapacity / 100);

      return total + (formulaCost ?? legacyCost);
    }, 0)
  );
}

export async function validateFederalBudgetImpact(
  db: Db,
  bill: Pick<Bill, "legislationTypeId" | "effectDirection" | "provisions" | "earmarkRiders">,
  budgetId: string = "federal"
): Promise<BudgetValidationResult> {
  const federalBudget = await federalBudgetCollection(db).findOne({ _id: budgetId });
  if (!federalBudget) {
    return { allowed: true, costAmount: 0, newTotalSpending: 0 };
  }

  const budgetCountryId = (federalBudget.countryId ||
    (federalBudget._id === COUNTRY_CONFIGS.UK.id
      ? COUNTRY_CONFIGS.UK.id
      : COUNTRY_CONFIGS.US.id)) as CountryId;
  const population = await getCountryPopulation(db, budgetCountryId);
  const costAmount = await calculateBillAnnualCost(db, bill, {
    budgetCapacity: federalBudget.revenue.total,
    gdp: federalBudget.gdp,
    population,
    countryId: budgetCountryId,
    nationalGdpPerCapita: population > 0 ? federalBudget.gdp / population : undefined,
    nationalMedianIncome: await resolveNationalMedianIncome(db, budgetCountryId),
    year: await resolveEraYear(db),
    // costModelV2 laws are priced on the REGIONAL-ROLLUP base and throw outright
    // without it — "costModelV2 pricing requires v2Base and a
    // political-legislation countryId". spending.ts already threads these two;
    // this gate did not, so every budget validation of a v2 law for a
    // COST_INCOME_ANCHORS country (US/UK/RU/DD) failed. The gate then FAILS OPEN,
    // so bills were being waved through unpriced rather than blocked.
    v2Base:
      budgetCountryId in COST_INCOME_ANCHORS
        ? await countryFiscalBase(db, budgetCountryId)
        : undefined,
    incomeBandIndex: (await getEraContext(db)).incomeBandIndexByCountry?.[budgetCountryId] ?? null,
  });
  if (costAmount === 0) {
    return { allowed: true, costAmount: 0, newTotalSpending: federalBudget.spending.total };
  }

  const newTotalSpending = federalBudget.spending.total + costAmount;
  const newDeficit = newTotalSpending - federalBudget.revenue.total;
  const newDebt =
    newDeficit > 0 ? federalBudget.debt.principal + newDeficit : federalBudget.debt.principal;

  const result: BudgetValidationResult = {
    allowed: true,
    costAmount,
    newTotalSpending,
    newDebt,
  };

  const borrowingLimit = effectiveBorrowingLimit({
    countryId: budgetCountryId,
    gdp: federalBudget.gdpSmoothed ?? federalBudget.gdp,
    storedCeiling: federalBudget.debt.ceiling,
  });
  if (newDebt > borrowingLimit) {
    result.warning = "DEBT_CEILING_EXCEEDED";
  } else if (federalBudget.debtToGdpRatio > 1.0) {
    result.warning = "HIGH_DEBT";
  }

  return result;
}

export async function validateStateBudgetImpact(
  db: Db,
  stateId: string,
  countryId: CountryId,
  bill: Pick<Bill, "legislationTypeId" | "effectDirection" | "provisions" | "earmarkRiders">
): Promise<BudgetValidationResult> {
  // Parliamentary regions fund bills from regionalBudgets. Reading the old
  // stateBudgets row here can reject a bill while the region page shows ample
  // funding from the live regional budget.
  const regionalBudget = isParliamentarySystem(getCountryConfig(countryId))
    ? await regionalBudgetsCollection(db).findOne({ _id: stateId, countryId })
    : null;
  const stateBudget = regionalBudget
    ? null
    : await stateBudgetsCollection(db).findOne({ _id: stateId, countryId });
  if (!regionalBudget && !stateBudget) {
    return { allowed: true, costAmount: 0, newTotalSpending: 0 };
  }

  const state = await statesCollection(db).findOne({ _id: stateId, countryId });
  const budgetCapacity = regionalBudget?.totalBudget ?? stateBudget?.revenue.total ?? 0;
  const currentSpending = regionalBudget
    ? regionalBudget.totalBudget - regionalBudget.surplus
    : (stateBudget?.spending.total ?? 0);
  const availableFunds = regionalBudget
    ? regionalBudget.totalBudget
    : (stateBudget?.revenue.total ?? 0) + (stateBudget?.balance ?? 0);
  const costAmount = await calculateBillAnnualCost(db, bill, {
    budgetCapacity,
    gdp: regionalBudget ? (state?.gdp ?? 0) * 1_000_000 : (stateBudget?.stateGdp ?? 0),
    population: state?.population ?? 0,
    countryId,
    nationalGdpPerCapita: await resolveNationalGdpPerCapita(db, countryId),
    nationalMedianIncome: await resolveNationalMedianIncome(db, countryId),
    year: await resolveEraYear(db),
    // Regional twin of the national fix above — priced on this region's own base.
    v2Base: countryId in COST_INCOME_ANCHORS ? await regionFiscalBase(db, stateId) : undefined,
    incomeBandIndex: (await getEraContext(db)).incomeBandIndexByCountry?.[countryId] ?? null,
  });
  if (costAmount === 0) {
    return { allowed: true, costAmount: 0, newTotalSpending: currentSpending };
  }

  // Revenue the same bill raises through its own tax-rate provisions funds its
  // spending. Only a net rise is credited, so a tax cut never adds a new refusal.
  const revenueCredit = await calculateBillTaxRevenueCredit(db, stateId, countryId, bill);
  const fundsWithBill = availableFunds + revenueCredit;
  const newTotalSpending = currentSpending + costAmount;

  if (newTotalSpending > fundsWithBill) {
    return {
      allowed: true,
      warning: "HIGH_DEBT",
      costAmount,
      newTotalSpending,
      newBalance: fundsWithBill - newTotalSpending,
      shortfall: newTotalSpending - fundsWithBill,
    };
  }

  return {
    allowed: true,
    costAmount,
    newTotalSpending,
    newBalance: fundsWithBill - newTotalSpending,
  };
}

/**
 * Net annual revenue the bill's tax-slider provisions add (never negative),
 * priced the same way the provision preview prices them.
 */
async function calculateBillTaxRevenueCredit(
  db: Db,
  stateId: string,
  countryId: CountryId,
  bill: Pick<Bill, "provisions">
): Promise<number> {
  const sliderProvisions = (bill.provisions ?? []).filter(
    (provision) => isPolicyProvision(provision) && provision.proposedRate !== undefined
  );
  if (sliderProvisions.length === 0) return 0;

  const typeIds = [
    ...new Set(
      sliderProvisions.map(
        (provision) => (provision as { legislationTypeId: string }).legislationTypeId
      )
    ),
  ];
  const legislationTypes = await legislationTypesCollection(db)
    .find({ _id: { $in: typeIds } })
    .toArray();
  const typeMap = new Map(legislationTypes.map((type) => [type._id, type]));

  let net = 0;
  for (const provision of sliderProvisions) {
    if (!isPolicyProvision(provision)) continue;
    const { fiscal } = await resolveProvisionFiscal(
      db,
      { scope: "region", countryId, regionId: stateId },
      typeMap.get(provision.legislationTypeId),
      { proposedRate: provision.proposedRate },
      undefined,
      undefined
    );
    net += fiscal?.revenueDelta ?? 0;
  }
  return Math.max(0, net);
}

export async function validateBudgetImpact(
  db: Db,
  bill: Pick<Bill, "legislationTypeId" | "effectDirection" | "provisions">,
  scope: "national" | "state",
  options: { stateId?: string; countryId?: CountryId; budgetId?: string } = {}
): Promise<BudgetValidationResult> {
  if (scope === "national") {
    return validateFederalBudgetImpact(db, bill, options.budgetId);
  } else if (options.stateId && options.countryId) {
    return validateStateBudgetImpact(db, options.stateId, options.countryId, bill);
  }

  return { allowed: true, costAmount: 0, newTotalSpending: 0 };
}
