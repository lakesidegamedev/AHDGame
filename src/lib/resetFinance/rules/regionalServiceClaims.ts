import type { RegionalProgramClaim } from "@/lib/governmentFinance/rules/regionalSettlement";
import { regionalStateBudgetCategory } from "@/lib/resetLegislation/rules/regionalBudgetCategory";
import {
  regionalOpeningBoardPayload,
  type ResetRegionalOpeningBoard,
} from "./regionalOpeningBoard";

/** Unmapped existing services and unreplaced opening law claims cannot be silently dropped on rollover. */
export function regionalOpeningServiceClaims(
  board: ResetRegionalOpeningBoard,
  supersededSourceIds?: ReadonlySet<string>
): Array<RegionalProgramClaim & { category: string }> {
  regionalOpeningBoardPayload([board]);
  if (!board.existingServicesByCategory)
    throw new Error(`Missing frozen opening service categories for ${board._id}`);
  const existing = Object.entries(board.existingServicesByCategory).map(([category, amount]) => ({
    category,
    programId: `opening-services:${board._id}:${category}`,
    legislationTypeId: `opening-services:${category}`,
    policyOptionId: "opening",
    authorizedCost: amount,
    obligationPriority: 5,
    fundingSemantics: "appropriation_included" as const,
    continuing: true,
  }));
  const allocated = board.allocatedClaims
    .filter((claim) => claim.annualBooked > 0 && !supersededSourceIds?.has(claim.sourceId))
    .map((claim) => ({
      category: regionalStateBudgetCategory(claim.familyId),
      programId: `opening-claim:${board._id}:${claim.sourceId}`,
      legislationTypeId: claim.sourceId,
      policyOptionId: "opening",
      authorizedCost: claim.annualBooked,
      obligationPriority: 5,
      fundingSemantics: "appropriation_included" as const,
      continuing: true,
    }));
  return [...existing, ...allocated];
}
