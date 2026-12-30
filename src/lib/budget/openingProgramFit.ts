/**
 * Fits the opening law costs of 2027 countries to the budgets they were seeded
 * with. Without it they collect a whole government's taxes while paying for part
 * of one. Runs at founding, and again once the first turn has booked bond coupons
 * and regional grants, which do not exist yet when the world is seeded.
 */
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { EnactedLaw, FederalBudget } from "@/lib/db/types/budget";
import type { LegislationType } from "@/lib/db/types/legislation";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { calculateFederalLawAnnualCosts, type FederalLawAnnualCost } from "@/lib/budget/spending";
import { refreshNationalBudgetRevenue } from "@/lib/budget/revenue";
import {
  FITTED_2027_COUNTRIES,
  composeProgramScales,
  openingProgramFitFactors,
} from "@/lib/budget/rules/openingProgramFit";
import { programCostsNetOfGrants } from "@/lib/budget/rules/formulaGrants";
import { withSessionDb } from "@/lib/db/sessionDb";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { budgetKeyForLaw } from "@/lib/politicalLegislation/budgetKeys";
import { getCatalog } from "@/lib/politicalLegislation/catalog";
import { projectLawToLegislationType } from "@/lib/politicalLegislation/project";
import type { LawCountryId } from "@/lib/politicalLegislation/types";
import { formulaGrants } from "@/lib/seeds/reference/formulaGrants";
import { scaleProgramCostModel } from "@/lib/seeds/reference/rules/openingProgramCostScale";

const OPENING_YEAR = 2027;

/** Every program a fit reprices, whatever its level. */
export function fittedLawTypes(countryId: LawCountryId) {
  return getCatalog(countryId, OPENING_YEAR).filter((law) => law.kind !== "tax");
}

/** Apply per-category cost factors to the enacted laws, every level a bill can choose, and the stored scales. */
async function repriceProgramBook(
  db: Db,
  countryId: LawCountryId,
  budget: FederalBudget,
  items: readonly FederalLawAnnualCost[],
  factors: Readonly<Record<string, number>>,
  marks: { $set: Partial<FederalBudget>; $unset?: Partial<Record<keyof FederalBudget, "">> }
): Promise<void> {
  const budgetId = getNationalBudgetId(countryId);
  const scales = composeProgramScales(budget.programCostScaleByCategoryBaseline, factors);

  const lawOps: AnyBulkWriteOperation<EnactedLaw>[] = items.flatMap(({ law }) => {
    const factor = factors[law.budgetCategory || "other"];
    return law.costModelV2 && factor !== undefined
      ? [
          {
            updateOne: {
              filter: { _id: law._id },
              update: { $set: { costModelV2: scaleProgramCostModel(law.costModelV2, factor) } },
            },
          },
        ]
      : [];
  });
  // Bills filed later price from these, so every level moves with the enacted one.
  const typeOps: AnyBulkWriteOperation<LegislationType>[] = fittedLawTypes(countryId).map((law) => {
    const doc = projectLawToLegislationType(law);
    const scale = scales[budgetKeyForLaw(law)] ?? budget.programCostScaleBaseline ?? 1;
    return {
      updateOne: {
        filter: { _id: doc._id },
        update: {
          $set: {
            policyOptions: (doc.policyOptions ?? []).map((option) =>
              option.costModelV2
                ? { ...option, costModelV2: scaleProgramCostModel(option.costModelV2, scale) }
                : option
            ),
          },
        },
      },
    };
  });
  // The stored scales describe the repriced laws, so they commit together.
  await withSessionDb(db, async (session) => {
    if (lawOps.length > 0) await enactedLawsCollection(session).bulkWrite(lawOps);
    if (typeOps.length > 0) await legislationTypesCollection(session).bulkWrite(typeOps);
    await federalBudgetCollection(session).updateOne(
      { _id: budgetId },
      {
        $set: { programCostScaleByCategoryBaseline: scales, ...marks.$set },
        ...(Object.keys(marks.$unset ?? {}).length > 0 ? { $unset: marks.$unset } : {}),
      }
    );
  });
}

/**
 * Reprice one country's book. False when its budget cannot be fitted.
 * `refitLater` marks it for the refit after its first turn.
 */
export async function fitOpeningProgramBook(
  db: Db,
  countryId: LawCountryId,
  refitLater = false
): Promise<boolean> {
  const budgetId = getNationalBudgetId(countryId);
  // Coupons and grants booked since the last refresh would otherwise be missed.
  if (!refitLater) await refreshNationalBudgetRevenue(db, [budgetId]);
  const budget = await federalBudgetCollection(db).findOne({ _id: budgetId });
  if (!budget?.revenue || !budget.spending) return false;
  const { items } = await calculateFederalLawAnnualCosts(db, budget);
  const programCostByCategory: Record<string, number> = {};
  for (const { law, amount } of items) {
    if (!law.costModelV2) continue;
    const category = law.budgetCategory || "other";
    programCostByCategory[category] = (programCostByCategory[category] ?? 0) + amount;
  }
  const factors = openingProgramFitFactors({
    gdp: budget.gdp,
    annualRevenue: budget.revenue.total,
    annualDebtService: budget.spending.debtInterest,
    spendingTotal: budget.spending.total,
    programCostByCategory,
    seededByCategory: budget.baselineSpendingByCategory,
  });
  if (!factors) return false;
  await repriceProgramBook(db, countryId, budget, items, factors, {
    $set: refitLater ? { openingProgramFitPending: true } : {},
    $unset: refitLater ? {} : { openingProgramFitPending: "" },
  });
  await refreshNationalBudgetRevenue(db, [budgetId]);
  return true;
}

/** Founding fit. Marks each country for the refit after its first turn. */
export async function fitFoundingProgramBooks(
  db: Db,
  log: (message: string) => void
): Promise<void> {
  for (const countryId of FITTED_2027_COUNTRIES) {
    if (!(await fitOpeningProgramBook(db, countryId, true))) continue;
    log(`Fitted 2027 ${countryId} program costs to its opening budget`);
  }
}

/** Turn-time refit for countries still marked. Costs one indexed read once they are done. */
export async function settlePendingProgramFits(db: Db, turn: number): Promise<void> {
  if (turn < 2) return;
  const pending = await federalBudgetCollection(db)
    .find({ openingProgramFitPending: true }, { projection: { countryId: 1 } })
    .toArray();
  for (const { countryId } of pending) await fitOpeningProgramBook(db, countryId as LawCountryId);
}

/**
 * Take the regional grants out of a book whose program costs were fitted to an
 * outlay total that already contained them. Runs once per country.
 */
export async function netGrantsFromProgramBook(db: Db, countryId: LawCountryId): Promise<boolean> {
  const budgetId = getNationalBudgetId(countryId);
  const budget = await federalBudgetCollection(db).findOne({ _id: budgetId });
  if (!budget?.spending || budget.programCostsExcludeGrants) return false;
  const { items } = await calculateFederalLawAnnualCosts(db, budget);
  const costs: Record<string, number> = {};
  for (const { law, amount } of items) {
    if (!law.costModelV2) continue;
    const category = law.budgetCategory || "other";
    costs[category] = (costs[category] ?? 0) + amount;
  }
  const net = programCostsNetOfGrants(costs, budget.spending.stateGrants, formulaGrants);
  const factors = Object.fromEntries(
    Object.entries(costs)
      .filter(([, cost]) => cost > 0)
      .map(([category, cost]) => [category, net[category] / cost])
  );
  if (Object.keys(factors).length === 0) return false;
  await repriceProgramBook(db, countryId, budget, items, factors, {
    $set: { programCostsExcludeGrants: true },
  });
  await refreshNationalBudgetRevenue(db, [budgetId]);
  return true;
}
