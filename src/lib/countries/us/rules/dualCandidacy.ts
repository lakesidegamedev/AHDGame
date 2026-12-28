import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { isPrimaryClosed } from "@/lib/elections/electionDeadlineFilters";
import { isGeneralOnlyElection } from "@/lib/elections/rules/generalOnly";
import type { Election } from "@/lib/db/types/election";

export function usCandidacyKind(
  country: string,
  electionType: string
): "us_senate" | "us_presidential_primary" | null {
  if (country !== COUNTRY_CONFIGS.US.id) return null;
  if (electionType === "senate") return "us_senate";
  if (electionType === "president") return "us_presidential_primary";
  return null;
}

type FilingWindowElection = Pick<
  Election,
  "endTurn" | "endTime" | "primaryEndTurn" | "primaryEndTime" | "primaryDurationHours" | "startTurn"
>;

/**
 * Whether a US Senate/Presidential race still accepts new filings at
 * (currentTurn, now). General-only races have no primary phase, so a primary
 * boundary stamped on the document must not close filing before endTurn.
 */
export function isUsCandidacyFilingOpen(
  election: FilingWindowElection,
  currentTurn: number,
  now: Date
): boolean {
  const ended =
    typeof election.endTurn === "number"
      ? currentTurn >= election.endTurn
      : !!election.endTime && now >= new Date(election.endTime);
  if (ended) return false;
  if (isGeneralOnlyElection(election)) return true;
  return !isPrimaryClosed(election, currentTurn, now);
}
