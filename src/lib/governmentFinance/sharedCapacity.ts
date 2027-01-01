/**
 * What each national law was worth while the laws of one department split its
 * capacity between them, and defence laws counted for nothing. Read once per
 * world, by the political metrics step, to hand every region back what its laws
 * gain from counting in full (`PoliticalMetricsDoc.lawCapacityBasis`).
 */
import type { Db } from "mongodb";
import type { DepartmentAccount, FederalBudget } from "@/lib/db/types/budget";
import type { LegislationType } from "@/lib/db/types/legislation";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { withNationalBudgetCountry } from "@/lib/db/repositories/federalBudget";
import { isSelfSettledPortfolio } from "./departmentCatalog";
import { withLawAdministration } from "./lawAdministrationCatalog";
import { settleCapacity } from "./rules/capacity";

type LawType = Pick<LegislationType, "_id" | "administration" | "policyOptions">;

/**
 * Null while this turn's settlement is missing: the strengths are not known then,
 * and the caller must leave the region as it is and try again next turn.
 */
export function sharedCapacityMultipliers(input: {
  countryId: string;
  turn: number;
  accounts: Readonly<Record<string, DepartmentAccount>>;
  delivered: ReadonlyMap<string, number>;
  types: ReadonlyMap<string, LawType>;
}): Map<string, number> | null {
  const { countryId, turn, accounts, delivered, types } = input;
  const shared = new Map(delivered);
  for (const lawId of delivered.keys()) {
    const portfolioId = types.get(lawId)?.administration?.primaryPortfolioId;
    if (portfolioId && isSelfSettledPortfolio(countryId, portfolioId)) shared.set(lawId, 0);
  }
  for (const account of Object.values(accounts)) {
    const stored = Object.values(account.programs);
    const active = stored
      .filter((program) => program.status !== "closed" && program.status !== "winding_down")
      .map((program) => {
        const implementation = types
          .get(program.legislationTypeId)
          ?.policyOptions?.find((option) => option.id === program.policyOptionId)?.implementation;
        const [capacityType, demand] = Object.entries(
          implementation?.capacityDemand ??
            (implementation?.capacityType ? { [implementation.capacityType]: 100 } : {})
        )[0] ?? [undefined, 0];
        return { program, capacityType, demand };
      });
    if (active.length > 0 && active.every(({ program }) => program.lastSettledTurn !== turn))
      return null;
    for (const { program, capacityType } of active) {
      const pool = capacityType ? account.capacityPools[capacityType] : undefined;
      if (!pool || program.lastSettledTurn !== turn || program.capacityRatio <= 0) continue;
      const ratio = settleCapacity({
        capacityType: pool.capacityType,
        maintenanceDemand: pool.maintenanceDemand,
        programDemand: active
          .filter((other) => other.capacityType === capacityType)
          .reduce((sum, other) => sum + other.demand, 0),
        sourceBreakdown: pool.sourceBreakdown,
      }).ratio;
      const lawId = program.legislationTypeId;
      shared.set(lawId, (delivered.get(lawId) ?? 0) * Math.min(1, ratio / program.capacityRatio));
    }
  }
  return shared;
}

export async function loadSharedCapacityMultipliersByCountry(
  db: Db,
  turn: number,
  deliveredByCountry: ReadonlyMap<string, ReadonlyMap<string, number>>,
  budgets: PromiseLike<readonly Pick<FederalBudget, "_id" | "countryId" | "departmentAccounts">[]>
): Promise<Map<string, Map<string, number>>> {
  const lawIds = [...new Set([...deliveredByCountry.values()].flatMap((map) => [...map.keys()]))];
  const [rows, stored] = await Promise.all([
    budgets,
    lawIds.length
      ? legislationTypesCollection(db)
          .find(
            { _id: { $in: lawIds } },
            { projection: { _id: 1, countryScope: 1, administration: 1, policyOptions: 1 } }
          )
          .toArray()
      : [],
  ]);
  const types = new Map<string, LawType>(
    withLawAdministration(stored).map((type) => [type._id, type])
  );
  const accountsByCountry = new Map(
    rows
      .map(withNationalBudgetCountry)
      .map((budget) => [budget.countryId, budget.departmentAccounts ?? {}])
  );
  const out = new Map<string, Map<string, number>>();
  for (const [countryId, delivered] of deliveredByCountry) {
    const shared = sharedCapacityMultipliers({
      countryId,
      turn,
      accounts: accountsByCountry.get(countryId) ?? {},
      delivered,
      types,
    });
    if (shared) out.set(countryId, shared);
  }
  return out;
}
