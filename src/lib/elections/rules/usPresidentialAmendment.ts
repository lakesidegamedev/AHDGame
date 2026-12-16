import { decideTwoRoundPresident, type TwoRoundDecision } from "./twoRoundPresident";

export type UsPresidentialAmendmentMethod = "national_plurality" | "national_runoff";
export type UsPresidentialElectionMethod = "electoral_college" | UsPresidentialAmendmentMethod;

export interface RatifiedUsPresidentialAmendment {
  proposalId: string;
  method: UsPresidentialAmendmentMethod;
  ratifiedTurn: number;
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
