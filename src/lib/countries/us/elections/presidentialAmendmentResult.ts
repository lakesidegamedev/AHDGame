import {
  decideTwoRoundPresident,
  type TwoRoundDecision,
} from "@/lib/elections/rules/twoRoundPresident";
import type { UsPresidentialAmendmentMethod } from "./presidentialAmendment";

export function decideNationalUsPresident(
  method: UsPresidentialAmendmentMethod,
  round: 1 | 2,
  votes: Readonly<Record<string, number>>
): TwoRoundDecision {
  return decideTwoRoundPresident(votes, method === "national_plurality" ? 2 : round);
}
