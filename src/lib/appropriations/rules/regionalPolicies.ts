import type { StatePolicy } from "@/lib/db/types/statePolicy";
import type { LegislationType } from "@/lib/db/types/legislation";
import type { RegionalBudget } from "@/lib/db/types/regionalBudget";
import { appropriationEffectStrength } from "./effectStrength";
import { legacyProgramProtected, programPercent, type FiscalSupply } from "./programFunding";

export function regionalFundedCosts(
  enacted: number,
  rows: readonly { authorizedCost: number; fundedAmount: number }[],
  supply: FiscalSupply
) {
  const remainder = enacted - rows.reduce((sum, row) => sum + row.authorizedCost, 0);
  return (
    rows.reduce((sum, row) => sum + row.fundedAmount, 0) +
    (remainder * programPercent(supply, "regionalOperations", remainder <= 0)) / 100
  );
}

/** Keep the priced policy with its authority so changes also work between budget rollovers. */
export function regionalPolicyReceipts(
  enactedBillCosts: number,
  costs: readonly { policy: StatePolicy; cost: number; category?: string }[],
  types: ReadonlyMap<string, LegislationType>,
  turn: number,
  supply: FiscalSupply | undefined
): Pick<RegionalBudget, "programSettlements" | "fundedBillCosts" | "unfundedBillCosts"> {
  if (!supply) return {};
  const programs: NonNullable<RegionalBudget["programSettlements"]> = {};
  for (const { policy, cost, category: pricedCategory } of costs) {
    if (!(cost > 0)) continue;
    const id = policy.legislationTypeId;
    const type = types.get(id);
    const option = type?.policyOptions?.find((option) => option.id === policy.policyOptionId);
    const category = pricedCategory ?? type?.budgetCategory ?? "other";
    const standing = legacyProgramProtected(
      id,
      category,
      option?.implementation?.fundingSemantics ?? type?.administration?.fundingSemantics
    );
    const percent = programPercent(supply, id, standing);
    const authorizedCost = (programs[id]?.authorizedCost ?? 0) + Math.round(cost);
    const fundedAmount = Math.round((authorizedCost * percent) / 100);
    programs[id] = {
      programId: id,
      legislationTypeId: id,
      policyOptionId: policy.policyOptionId ?? "current",
      budgetCategory: category,
      standingSupply: standing,
      authorizedCost,
      fundedAmount,
      unfundedAmount: Math.max(0, authorizedCost - fundedAmount),
      implementationFactor: Math.min(1, percent / 100),
      ...(percent !== 100 && authorizedCost > 0
        ? {
            metricEffectMultiplier: appropriationEffectStrength(
              Math.min(percent / 100, fundedAmount / authorizedCost)
            ),
          }
        : {}),
      obligationPriority: option?.implementation?.obligationPriority ?? 5,
      lastSettledTurn: turn,
      validThroughTurn: turn,
    };
  }
  const fundedBillCosts = regionalFundedCosts(enactedBillCosts, Object.values(programs), supply);
  return {
    programSettlements: programs,
    fundedBillCosts,
    unfundedBillCosts: Math.max(0, enactedBillCosts - fundedBillCosts),
  };
}
