/**
 * Party treasury limits. Above a configured limit, a member request or send
 * needs the selected leadership, committee member, or committee vote approval.
 * Double mode retains its two distinct officer signatures.
 */
export type FundsApprovalMethod =
  "committee_vote" | "leadership" | "leadership_or_committee" | "leadership_or_vote";

export interface FundsApprovalState {
  type: "request" | "send";
  mode: "single" | "double";
  proposerId: string;
  officerApprovals: string[];
  policyApproverId?: string;
  votePassed: boolean;
  method?: FundsApprovalMethod;
}

export function fundsApprovalsComplete(state: FundsApprovalState): boolean {
  const officers = new Set(state.officerApprovals);
  const policySigned =
    state.method !== "committee_vote" &&
    !!state.policyApproverId &&
    state.policyApproverId !== state.proposerId;
  const policyVote =
    state.votePassed &&
    (state.method === "committee_vote" || state.method === "leadership_or_vote");
  const policySatisfied = !state.method || policySigned || policyVote;
  if (!policySatisfied) return false;
  if (state.mode === "double") return officers.size >= 2;
  if (state.type === "send") return officers.size >= 1;
  return officers.size >= 1 || (Boolean(state.method) && (policySigned || policyVote));
}
