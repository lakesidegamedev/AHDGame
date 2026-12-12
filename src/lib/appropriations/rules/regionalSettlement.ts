import { appropriationEffectStrength } from "./effectStrength";
import { settleRegionalBudget } from "@/lib/governmentFinance/rules/regionalSettlement";
import {
  hasStandingProgramSupply,
  programPercent,
  regionalSupplyLine,
  type FiscalSupply,
  type RegionalSupplyRow,
} from "./programFunding";

/** Allocate available cash against voted limits, retaining each law's cost for the next fiscal period. */
export function settleSuppliedRegionalBudget(
  input: Parameters<typeof settleRegionalBudget>[0],
  supply?: FiscalSupply,
  previous?: Readonly<Record<string, RegionalSupplyRow>>
): ReturnType<typeof settleRegionalBudget> {
  if (!supply) return settleRegionalBudget(input);
  const limits = new Map<string, { authorizedCost: number; percent: number; standing: boolean }>();
  const claims = input.claims.map((claim) => {
    const prior = previous?.[claim.programId];
    const line = regionalSupplyLine({
      ...claim,
      budgetCategory: claim.category ?? prior?.budgetCategory,
      supplyProgramId: prior?.supplyProgramId,
      standingSupply: prior?.supplyProgramId
        ? prior.standingSupply
        : claim.fundingSemantics === "standing_mandatory",
    });
    const percent = programPercent(
      supply,
      line.programId,
      claim.authorizedCost === 0 || line.protected
    );
    const authorizedCost = Math.round(claim.authorizedCost);
    limits.set(claim.programId, {
      authorizedCost,
      percent,
      standing: hasStandingProgramSupply(supply, line.programId, line.protected),
    });
    return { ...claim, authorizedCost: Math.round((authorizedCost * percent) / 100) };
  });
  const result = settleRegionalBudget({ ...input, claims });
  const programs = result.programs.map((program) => {
    const { authorizedCost, percent, standing } = limits.get(program.programId)!;
    const paidRatio = authorizedCost > 0 ? program.fundedAmount / authorizedCost : percent / 100;
    const implementationFactor = Math.min(1, paidRatio);
    const strength =
      standing || authorizedCost === 0
        ? implementationFactor
        : appropriationEffectStrength(Math.min(percent / 100, paidRatio));
    return {
      ...program,
      authorizedCost,
      unfundedAmount: Math.max(0, authorizedCost - program.fundedAmount),
      implementationFactor,
      ...(strength !== implementationFactor && { metricEffectMultiplier: strength }),
    };
  });
  return {
    ...result,
    programs,
    totalAuthorized:
      result.reservedNonProgramSpending +
      programs.reduce((sum, row) => sum + row.authorizedCost, 0),
    totalUnfunded: programs.reduce((sum, row) => sum + row.unfundedAmount, 0),
  };
}
