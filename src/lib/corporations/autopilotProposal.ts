import type { Corporation, CorpAutopilotProposal } from "@/lib/db/types/corporation";
import { isAutopilotRun } from "./autopilot";

/** A proposal belongs to this CEO, this autopilot session and its current ask policy. */
export function currentAutopilotProposal(
  corp: Corporation,
  kind: "found" | "dividends",
  id: string
): CorpAutopilotProposal | null {
  const proposal = corp.autopilot?.proposals?.[kind];
  if (
    !isAutopilotRun(corp) ||
    !proposal ||
    proposal.kind !== kind ||
    proposal.id !== id ||
    !corp.ceoId ||
    !corp.userId ||
    proposal.ceoId !== corp.ceoId.toString() ||
    proposal.userId !== corp.userId.toString() ||
    corp.operatorPolicy?.actions?.[kind] !== "ask"
  )
    return null;
  return proposal;
}
