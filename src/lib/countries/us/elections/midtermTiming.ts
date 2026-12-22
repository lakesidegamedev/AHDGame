import {
  CANONICAL_REAL_ELECTION_YEARS_BY_PRESET,
  DEFAULT_CYCLE_ANCHOR_CONTEXT,
  type CycleAnchorContext,
} from "@/lib/elections/cycleAnchorContext";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { electionToLarpYear } from "@/lib/utils/formatters";

const NON_MIDTERM_US_TYPES = new Set(["president", "special_president"]);

/**
 * Determine whether a US election falls in a non-presidential (midterm or
 * off-year) calendar year so midterm opposition backlash applies cleanly to
 * House, Senate, and Governor cycles while excluding presidential election years.
 */
export function isUSMidtermElection(input: {
  countryId: string | null | undefined;
  electionType: string;
  cycle: number;
  electionYear?: number | null;
  senateClass?: number | null;
  chamberClass?: number | null;
  state?: string | null;
  ctx?: CycleAnchorContext;
}): boolean {
  if (input.countryId !== "US") return false;
  if (input.cycle <= 0) return false;
  if (NON_MIDTERM_US_TYPES.has(input.electionType)) return false;

  const ctx = input.ctx ?? DEFAULT_CYCLE_ANCHOR_CONTEXT;
  const years =
    CANONICAL_REAL_ELECTION_YEARS_BY_PRESET[ctx.preset] ??
    CANONICAL_REAL_ELECTION_YEARS_BY_PRESET[DEFAULT_SEED_PRESET];
  const year =
    typeof input.electionYear === "number" && Number.isFinite(input.electionYear)
      ? input.electionYear
      : electionToLarpYear(
          input.electionType,
          input.cycle,
          input.senateClass,
          input.chamberClass,
          ctx,
          "US",
          input.state ?? undefined
        );
  const offset = (((year - years.president) % 4) + 4) % 4;
  return offset !== 0;
}
