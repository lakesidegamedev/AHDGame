/**
 * Pure rules for campaign-finance scrutiny audits and scandals.
 *
 * When a PAC action pushes scrutiny across its threshold (entering a new
 * restriction window when the group was not already restricted), regulators
 * assess a bounded fine on remaining treasury funds, impose a small bounded
 * approval hit on the group's head character, and emit a news wire bulletin.
 */

export const AUDIT_FINE_TREASURY_RATE = 0.1;
export const AUDIT_FINE_MAX_ANCHOR = 5_000;
export const AUDIT_APPROVAL_PENALTY_MIN = 2;
export const AUDIT_APPROVAL_PENALTY_MAX = 4;

export interface AuditScandalInput {
  groupName: string;
  wasAlreadyRestricted: boolean;
  restrictedUntilTurn: number | null;
  currentTurn: number;
  treasuryAfterSpend: number;
  maxFineLocal: number;
  scrutinyAfterAction: number;
  scrutinyThreshold: number;
}

export interface AuditScandalPlan {
  triggered: true;
  fineAmount: number;
  /** Negative integer bounded between -4 and -2. */
  approvalPenalty: number;
  restrictedUntilTurn: number;
  restrictionTurns: number;
  headline: string;
  memo: string;
}

export function computeAuditApprovalPenalty(
  scrutinyAfterAction: number,
  scrutinyThreshold: number
): number {
  const excess = Math.max(0, scrutinyAfterAction - scrutinyThreshold);
  if (excess >= 15) return -AUDIT_APPROVAL_PENALTY_MAX;
  if (excess >= 5) return -(AUDIT_APPROVAL_PENALTY_MIN + 1);
  return -AUDIT_APPROVAL_PENALTY_MIN;
}

export function evaluateAuditScandal(input: AuditScandalInput): AuditScandalPlan | null {
  if (input.wasAlreadyRestricted) return null;
  if (input.restrictedUntilTurn == null) return null;

  const maxFine = Number.isFinite(input.maxFineLocal)
    ? Math.max(0, Math.floor(input.maxFineLocal))
    : 0;
  const treasury = Number.isFinite(input.treasuryAfterSpend)
    ? Math.max(0, Math.floor(input.treasuryAfterSpend))
    : 0;
  const fineAmount = Math.min(maxFine, Math.floor(treasury * AUDIT_FINE_TREASURY_RATE));
  const approvalPenalty = computeAuditApprovalPenalty(
    input.scrutinyAfterAction,
    input.scrutinyThreshold
  );
  const restrictionTurns = Math.max(0, input.restrictedUntilTurn - input.currentTurn);
  const groupLabel = input.groupName.trim() || "Political group";
  const fineClause =
    fineAmount > 0 ? ` and assessing a ${fineAmount.toLocaleString()} regulatory fine` : "";
  const headline = `Campaign-finance regulators opened an audit of ${groupLabel}, restricting spending through turn ${input.restrictedUntilTurn} (${restrictionTurns} turns)${fineClause}.`;
  const memo = `Scrutiny audit fine (${input.scrutinyAfterAction}/${input.scrutinyThreshold}; restricted until T${input.restrictedUntilTurn})`;

  return {
    triggered: true,
    fineAmount,
    approvalPenalty,
    restrictedUntilTurn: input.restrictedUntilTurn,
    restrictionTurns,
    headline,
    memo,
  };
}
