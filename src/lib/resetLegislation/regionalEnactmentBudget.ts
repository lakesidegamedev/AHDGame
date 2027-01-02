import type { ClientSession, Db } from "mongodb";
import { getCountryConfig, isParliamentarySystem, type CountryId } from "@/lib/constants/countries";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { buildResetRegionalProgramClaims } from "./rules/regionalClaims";
import { regionalStateBudgetCategory } from "./rules/regionalBudgetCategory";
import type { ResetLawProgramDocument } from "./program";

function resolveCategoryDeltas(
  delta: number,
  programs: readonly ResetLawProgramDocument[],
  explicit?: Readonly<Record<string, number>>
): Record<string, number> {
  if (explicit && Object.keys(explicit).length > 0) {
    return Object.fromEntries(Object.entries(explicit).filter(([, amount]) => amount !== 0));
  }
  if (delta === 0 || programs.length === 0) return {};
  const categories = [...new Set(programs.map((p) => regionalStateBudgetCategory(p.familyId)))];
  if (categories.length === 1) return { [categories[0]!]: delta };
  const totalAlloc = programs.reduce((sum, p) => sum + Math.max(0, p.annualAgencyAllocation), 0);
  const out: Record<string, number> = {};
  let assigned = 0;
  for (let i = 0; i < programs.length; i++) {
    const program = programs[i]!;
    const category = regionalStateBudgetCategory(program.familyId);
    const share =
      i === programs.length - 1
        ? delta - assigned
        : totalAlloc > 0
          ? Math.round((delta * Math.max(0, program.annualAgencyAllocation)) / totalAlloc)
          : Math.round(delta / programs.length);
    out[category] = (out[category] ?? 0) + share;
    assigned += share;
  }
  return Object.fromEntries(Object.entries(out).filter(([, amount]) => amount !== 0));
}

export async function bookRegionalLawDemand(
  db: Db,
  input: {
    country: CountryId;
    regionId: string;
    delta: number;
    programs: ResetLawProgramDocument[];
    categoryDeltas?: Readonly<Record<string, number>>;
    session: ClientSession;
  }
) {
  const { country, regionId, delta, programs, categoryDeltas, session } = input;
  const filter = { _id: regionId, countryId: country };
  const regional = isParliamentarySystem(getCountryConfig(country))
    ? await regionalBudgetsCollection(db).findOne(filter, {
        session,
        projection: { _id: 1, programSettlements: 1 },
      })
    : null;
  const state = regional
    ? null
    : await stateBudgetsCollection(db).findOne(filter, {
        session,
        projection: { _id: 1, authorizedSpending: 1, regionalProgramSettlements: 1 },
      });
  if (!regional && !state) throw new Error("The regional budget is unavailable at enactment");
  const key = regional ? "programSettlements" : "regionalProgramSettlements";
  const pending = Object.fromEntries(
    buildResetRegionalProgramClaims({ programs }).map((p) => [
      p.programId,
      {
        budgetCategory: regionalStateBudgetCategory(p.legislationTypeId),
        programId: p.programId,
        legislationTypeId: p.legislationTypeId,
        policyOptionId: p.policyOptionId,
        authorizedCost: p.authorizedCost,
        fundedAmount: 0,
        unfundedAmount: p.authorizedCost,
        implementationFactor: 0,
        obligationPriority: p.obligationPriority,
        lastSettledTurn: 0,
        validThroughTurn: 0,
      },
    ])
  );
  const settlements = {
    [key]: {
      ...(regional?.programSettlements ?? state?.regionalProgramSettlements ?? {}),
      ...pending,
    },
  };
  if (regional) {
    const written = await regionalBudgetsCollection(db).updateOne(
      filter,
      { $inc: { enactedBillCosts: delta, surplus: -delta }, $set: settlements },
      { session }
    );
    if (written.matchedCount !== 1) throw new Error("Regional budget changed during enactment");
  } else {
    const resolvedDeltas = resolveCategoryDeltas(delta, programs, categoryDeltas);
    const categoryInc: Record<string, number> = {};
    for (const [category, catDelta] of Object.entries(resolvedDeltas)) {
      categoryInc[`spending.byCategory.${category}`] = catDelta;
      if (state?.authorizedSpending) {
        categoryInc[`authorizedSpending.byCategory.${category}`] = catDelta;
      }
    }
    const written = await stateBudgetsCollection(db).updateOne(
      filter,
      {
        $inc: {
          "spending.total": delta,
          surplus: -delta,
          ...(state?.authorizedSpending ? { "authorizedSpending.total": delta } : {}),
          ...categoryInc,
        },
        $set: settlements,
      },
      { session }
    );
    if (written.matchedCount !== 1) throw new Error("State budget changed during enactment");
  }
}
