import { apiErrorText } from "@/lib/errors/catalog";

export type VoteRequest =
  | { action: "vote"; vote: "for" | "against" | "abstain"; isOtherChamber: boolean }
  | { action: "veto_override_vote"; vote: string };

// A lost response says nothing about whether the server recorded the vote.
// Only refresh the bill after that point. The caller keeps voting locked until
// the game returns current permissions and the player's recorded choice.
export async function submitVote(
  id: string,
  request: VoteRequest,
  refresh: () => Promise<boolean>
) {
  let receipt: string | undefined;
  try {
    const response = await fetch("/api/congress/bills/" + id, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    if (response.status < 500 && response.status !== 408) {
      const result = await response.json();
      if (!response.ok)
        return {
          kind: "rejected",
          message: apiErrorText(result, "Request failed. Try again."),
        } as const;
      receipt = result.message;
    }
  } catch {
    // Includes an interrupted response body.
  }
  if (!(await refresh())) return { kind: "unavailable", message: receipt } as const;
  if (!receipt)
    return {
      kind: "refreshed",
      message: "We lost the response. The bill now shows the latest voting record.",
    } as const;
  return { kind: "confirmed", message: receipt } as const;
}
