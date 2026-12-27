import type { OrgComplianceStage } from "@/lib/db/types/orgEnhancements";
import { DEFENSE_PLEDGE_TARGET_PCT } from "@/lib/constants/orgPosture";

export interface ComplianceEvaluationInput {
  duesInArrears?: boolean;
  defenseSharePct?: number | null;
  requiresDefensePledge?: boolean;
  embargoBreaches?: number;
  defiedCeasefire?: boolean;
  previousStrikes?: number;
  waiverActive?: boolean;
}

export interface ComplianceEvaluationResult {
  strikes: number;
  stage: OrgComplianceStage;
  reasons: string[];
}

export function complianceStageForStrikes(strikes: number): OrgComplianceStage {
  if (strikes <= 0) return "compliant";
  if (strikes === 1) return "infringement_notice";
  if (strikes === 2) return "aid_freeze";
  if (strikes === 3) return "voting_suspended";
  return "expulsion_eligible";
}

/**
 * Pure compliance evaluator feeding the org enforcement ladder:
 * compliant -> infringement_notice -> aid_freeze -> voting_suspended -> expulsion_eligible.
 */
export function evaluateOrgCompliance(
  input: ComplianceEvaluationInput
): ComplianceEvaluationResult {
  if (input.waiverActive) {
    return { strikes: 0, stage: "compliant", reasons: ["Temporary waiver active."] };
  }

  let added = 0;
  const reasons: string[] = [];

  if (input.duesInArrears) {
    added += 1;
    reasons.push("Outstanding organization dues arrears.");
  }
  if (
    input.requiresDefensePledge &&
    typeof input.defenseSharePct === "number" &&
    input.defenseSharePct < DEFENSE_PLEDGE_TARGET_PCT
  ) {
    added += 1;
    reasons.push(
      `Defense spending ${input.defenseSharePct.toFixed(1)}% below ${DEFENSE_PLEDGE_TARGET_PCT}% pledge.`
    );
  }
  if ((input.embargoBreaches ?? 0) > 0) {
    added += 1;
    reasons.push(`Violated active organization embargo (${input.embargoBreaches}x).`);
  }
  if (input.defiedCeasefire) {
    added += 2;
    reasons.push("Defied binding organization ceasefire demand.");
  }

  const base = Math.max(0, Math.round(input.previousStrikes ?? 0));
  const strikes = added > 0 ? Math.min(5, base + added) : Math.max(0, base - 1);
  return {
    strikes,
    stage: complianceStageForStrikes(strikes),
    reasons,
  };
}
