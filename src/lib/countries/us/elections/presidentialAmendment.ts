import type { Election } from "@/lib/db/types/election";
import {
  decideTwoRoundPresident,
  type TwoRoundDecision,
} from "@/lib/elections/rules/twoRoundPresident";

export const US_PRESIDENTIAL_AMENDMENT_METHODS = ["national_plurality", "national_runoff"] as const;
export type UsPresidentialAmendmentMethod = (typeof US_PRESIDENTIAL_AMENDMENT_METHODS)[number];
export type UsPresidentialElectionMethod = "electoral_college" | UsPresidentialAmendmentMethod;

export const US_PRESIDENTIAL_METHOD_LABELS: Record<UsPresidentialElectionMethod, string> = {
  electoral_college: "Electoral College",
  national_plurality: "National popular vote",
  national_runoff: "Two-round national vote",
};

export const US_PRESIDENTIAL_AMENDMENT_TEXT: Record<UsPresidentialAmendmentMethod, string> = {
  national_plurality: "The presidential ticket with the most votes nationwide wins.",
  national_runoff:
    "A presidential ticket that wins a majority nationwide is elected. Otherwise, the top two tickets meet in a runoff.",
};

export interface RatifiedUsPresidentialAmendment {
  proposalId: string;
  method: UsPresidentialAmendmentMethod;
  ratifiedTurn: number;
}

export function usesNationalUsPresidentialVote(
  method: UsPresidentialElectionMethod | undefined
): method is UsPresidentialAmendmentMethod {
  return method === "national_plurality" || method === "national_runoff";
}

export function isUsPresidentialElection(election: Pick<Election, "electionType" | "countryId">) {
  return election.electionType === "president" && (election.countryId ?? "US") === "US";
}

export function usPresidentialMethodAtOpening(
  amendment: RatifiedUsPresidentialAmendment | undefined,
  openingTurn: number
): UsPresidentialElectionMethod {
  return amendment && amendment.ratifiedTurn < openingTurn ? amendment.method : "electoral_college";
}

export function decideNationalUsPresident(
  method: UsPresidentialAmendmentMethod,
  round: 1 | 2,
  votes: Readonly<Record<string, number>>
): TwoRoundDecision {
  return decideTwoRoundPresident(votes, method === "national_plurality" ? 2 : round);
}

export function requiredRatifyingStates(eligibleStates: number): number {
  return Math.ceil((eligibleStates * 3) / 4);
}

export type StateRatificationVote = "approved" | "rejected";

export function assessPresidentialRatification(
  eligibleStateIds: ReadonlySet<string>,
  votes: Readonly<Record<string, StateRatificationVote>>
) {
  let approved = 0;
  let rejected = 0;
  for (const stateId of eligibleStateIds) {
    if (votes[stateId] === "approved") approved++;
    if (votes[stateId] === "rejected") rejected++;
  }
  const required = requiredRatifyingStates(eligibleStateIds.size);
  const pending = eligibleStateIds.size - approved - rejected;
  let status: "pending" | "ratified" | "failed" = "pending";
  if (required === 0 || approved + pending < required) status = "failed";
  else if (approved >= required) status = "ratified";
  return { status, required, approved, rejected, pending };
}
