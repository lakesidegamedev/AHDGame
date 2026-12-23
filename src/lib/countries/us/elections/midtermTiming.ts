import {
  CANONICAL_REAL_ELECTION_YEARS_BY_PRESET,
  DEFAULT_CYCLE_ANCHOR_CONTEXT,
  type CycleAnchorContext,
} from "@/lib/elections/cycleAnchorContext";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { electionToLarpYear } from "@/lib/utils/formatters";

const NON_MIDTERM_US_TYPES = new Set(["president", "special_president"]);
const SPECIAL_US_TYPES = new Set([
  "special_house",
  "special_senate",
  "special_governor",
  "special_stateSenate",
]);

/**
 * Determine whether a US election falls in a non-presidential (midterm or
 * off-year) calendar year so midterm opposition backlash applies cleanly to
 * House, Senate, Governor, and special cycles while excluding presidential years.
 */
export function isUSMidtermElection(input: {
  countryId: string | null | undefined;
  electionType: string;
  cycle: number;
  electionYear?: number | null;
  senateClass?: number | null;
  chamberClass?: number | null;
  state?: string | null;
  startTurn?: number | null;
  endTurn?: number | null;
  ctx?: CycleAnchorContext;
}): boolean {
  if ((input.countryId ?? "US") !== "US") return false;
  if (NON_MIDTERM_US_TYPES.has(input.electionType)) return false;

  const isSpecial = SPECIAL_US_TYPES.has(input.electionType);
  if (!isSpecial && input.cycle <= 0) return false;

  const ctx = input.ctx ?? DEFAULT_CYCLE_ANCHOR_CONTEXT;
  const years =
    CANONICAL_REAL_ELECTION_YEARS_BY_PRESET[ctx.preset] ??
    CANONICAL_REAL_ELECTION_YEARS_BY_PRESET[DEFAULT_SEED_PRESET];

  let year: number;
  if (typeof input.electionYear === "number" && Number.isFinite(input.electionYear)) {
    year = input.electionYear;
  } else if (isSpecial) {
    const turnRef =
      typeof input.endTurn === "number" && Number.isFinite(input.endTurn) && input.endTurn > 0
        ? input.endTurn
        : typeof input.startTurn === "number" &&
            Number.isFinite(input.startTurn) &&
            input.startTurn > 0
          ? input.startTurn
          : null;
    if (turnRef === null) return false;
    year = ctx.startingYear + Math.floor((turnRef - 1) / TURNS_PER_YEAR);
  } else {
    year = electionToLarpYear(
      input.electionType,
      input.cycle,
      input.senateClass,
      input.chamberClass,
      ctx,
      "US",
      input.state ?? undefined
    );
  }

  const offset = (((year - years.president) % 4) + 4) % 4;
  return offset !== 0;
}

/**
 * True during the first two years of a US presidential term (leading into the
 * midterm election), and false during the final two years of the presidency.
 * When the sitting party wins re-election, the next term's Year 1 re-enters
 * the midterm lead-in window.
 */
export function isUSMidtermLeadInWindow(input: {
  currentYear: number | null | undefined;
  preset?: string | null;
}): boolean {
  if (typeof input.currentYear !== "number" || !Number.isFinite(input.currentYear)) {
    return false;
  }
  const years =
    (input.preset ? CANONICAL_REAL_ELECTION_YEARS_BY_PRESET[input.preset] : undefined) ??
    CANONICAL_REAL_ELECTION_YEARS_BY_PRESET[DEFAULT_SEED_PRESET];
  const offset = (((input.currentYear - years.president) % 4) + 4) % 4;
  return offset === 1 || offset === 2;
}
