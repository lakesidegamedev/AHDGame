import { TURNS_PER_YEAR } from "@/lib/constants/calendar";

export const OMNIBUS_YEARS = 4;
export const MIN_OMNIBUS_YEARS = 2;
export const MAX_OMNIBUS_YEARS = 7;
export const OMNIBUS_TURNS = OMNIBUS_YEARS * TURNS_PER_YEAR;
export const PRESIDENTIAL_CYCLE_TURNS = 4 * TURNS_PER_YEAR;
/** Minimum funded turns after a presidential election so Congress has time for House + Senate votes. */
export const POST_ELECTION_MIN_RUNWAY_TURNS = 64;
export const MAX_ESCALATION_PERCENT = 25;
export const MAX_SUPPLY_PERCENT = 200;
export const OMNIBUS_QUICK_SET_PERCENTS = [25, 50, 100, 125, 150, 175, 200] as const;
export const OMNIBUS_PRESET_ANNUAL_RATES = [1, 2, 3, 5, 10] as const;

const NUMBER_WORDS: Record<number, string> = {
  2: "Two",
  3: "Three",
  4: "Four",
  5: "Five",
  6: "Six",
  7: "Seven",
};

export function numberToTitleWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

export type SupplyEscalation =
  { mode: "none" } | { mode: "economic" } | { mode: "preset"; annualPercent: number };

export interface SupplyDrafterDelegation {
  presidentCharacterId: string;
  delegateCharacterId: string;
  delegateName: string;
  delegatedAtTurn: number;
}

export interface EscalatedGrantLike {
  periodStart: number;
  durationYears?: number;
  escalation?: SupplyEscalation;
  baselineEconomicRate?: number;
  annualEconomicRates?: number[];
}

export function clampEconomicEscalationRate(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  return Math.min(MAX_ESCALATION_PERCENT, Math.round(rate * 10) / 10);
}

export function combinedEconomicEscalationRate(
  gdpGrowth: number | undefined,
  inflationRate: number | undefined
): number {
  const gdp = typeof gdpGrowth === "number" && Number.isFinite(gdpGrowth) ? gdpGrowth : 0;
  const inflation =
    typeof inflationRate === "number" && Number.isFinite(inflationRate) ? inflationRate : 0;
  return clampEconomicEscalationRate(gdp + inflation);
}

export function isValidSupplyEscalation(value: unknown): value is SupplyEscalation {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.mode === "none" || candidate.mode === "economic") {
    return Object.keys(candidate).length === 1;
  }
  if (candidate.mode === "preset") {
    return (
      Object.keys(candidate).length === 2 &&
      typeof candidate.annualPercent === "number" &&
      Number.isInteger(candidate.annualPercent) &&
      candidate.annualPercent >= 1 &&
      candidate.annualPercent <= MAX_ESCALATION_PERCENT
    );
  }
  return false;
}

/** First fiscal-year boundary strictly after `electionTurn` leaving at least `minRunway` turns. */
export function firstFiscalStartWithRunway(
  electionTurn: number,
  fiscalStart: number,
  minRunway = POST_ELECTION_MIN_RUNWAY_TURNS
): number {
  const target = electionTurn + minRunway;
  const offset = Math.ceil((target - fiscalStart) / TURNS_PER_YEAR);
  return Math.max(1, fiscalStart + offset * TURNS_PER_YEAR);
}

export function recentPresidentialElection(
  turn: number,
  presidentialAnchorTurn: number | undefined,
  cycleTurns = PRESIDENTIAL_CYCLE_TURNS
): number | null {
  if (
    presidentialAnchorTurn === undefined ||
    !Number.isSafeInteger(presidentialAnchorTurn) ||
    presidentialAnchorTurn < 1 ||
    !Number.isSafeInteger(cycleTurns) ||
    cycleTurns < TURNS_PER_YEAR ||
    turn < presidentialAnchorTurn
  ) {
    return null;
  }
  const cyclesElapsed = Math.floor((turn - presidentialAnchorTurn) / cycleTurns);
  return presidentialAnchorTurn + cyclesElapsed * cycleTurns;
}

export function nextPresidentialElection(
  turn: number,
  presidentialAnchorTurn: number | undefined,
  cycleTurns = PRESIDENTIAL_CYCLE_TURNS
): number | null {
  if (
    presidentialAnchorTurn === undefined ||
    !Number.isSafeInteger(presidentialAnchorTurn) ||
    presidentialAnchorTurn < 1 ||
    !Number.isSafeInteger(cycleTurns) ||
    cycleTurns < TURNS_PER_YEAR
  ) {
    return null;
  }
  if (turn <= presidentialAnchorTurn) return presidentialAnchorTurn;
  const nextCycle = Math.ceil((turn - presidentialAnchorTurn) / cycleTurns);
  return presidentialAnchorTurn + nextCycle * cycleTurns;
}

/**
 * Last turn covered by automatic post-election transition funding, or null outside a
 * post-election transition window. Guarantees a newly elected government never faces
 * an immediate Day-1 shutdown before the legislature can vote on a new multi-year budget.
 */
export function postElectionTransitionThrough(
  turn: number,
  fiscalStart: number,
  presidentialAnchorTurn: number | undefined,
  cycleTurns = PRESIDENTIAL_CYCLE_TURNS
): number | null {
  const recent = recentPresidentialElection(turn, presidentialAnchorTurn, cycleTurns);
  if (recent === null) return null;
  const through = firstFiscalStartWithRunway(recent, fiscalStart) - 1;
  return turn <= through ? through : null;
}

/** Upcoming staggered cycle deadline leaving post-election runway for the incoming government. */
export function staggeredOmnibusDeadline(
  turn: number,
  fiscalStart: number,
  presidentialAnchorTurn: number | undefined,
  cycleTurns = PRESIDENTIAL_CYCLE_TURNS
): number | null {
  const bridge = postElectionTransitionThrough(
    turn,
    fiscalStart,
    presidentialAnchorTurn,
    cycleTurns
  );
  if (bridge !== null) return bridge + 1;
  const upcoming = nextPresidentialElection(turn, presidentialAnchorTurn, cycleTurns);
  if (upcoming === null) return null;
  return firstFiscalStartWithRunway(upcoming, fiscalStart);
}

export function grantYearIndex(
  grant: Pick<EscalatedGrantLike, "periodStart" | "durationYears">,
  turn: number
): number {
  const years = grant.durationYears ?? 1;
  if (years <= 1 || turn <= grant.periodStart) return 0;
  return Math.min(years - 1, Math.floor((turn - grant.periodStart) / TURNS_PER_YEAR));
}

export function escalationFactorForYear(
  escalation: SupplyEscalation | undefined,
  yearIndex: number,
  options?: { baselineEconomicRate?: number; annualEconomicRates?: readonly number[] }
): number {
  if (!escalation || escalation.mode === "none" || yearIndex <= 0) return 1;
  if (escalation.mode === "preset") {
    const rate = Math.max(0, Math.min(MAX_ESCALATION_PERCENT, escalation.annualPercent));
    return (1 + rate / 100) ** yearIndex;
  }
  let factor = 1;
  const fallback = clampEconomicEscalationRate(options?.baselineEconomicRate ?? 0);
  for (let step = 0; step < yearIndex; step++) {
    const realized = options?.annualEconomicRates?.[step];
    const rate =
      typeof realized === "number" && Number.isFinite(realized)
        ? clampEconomicEscalationRate(realized)
        : fallback;
    factor *= 1 + rate / 100;
  }
  return factor;
}

export function escalatedSupplyPercent(
  basePercent: number,
  grant: EscalatedGrantLike | undefined,
  turn: number,
  maxSupplyPercent: number
): number {
  if (basePercent <= 0) return 0;
  if (!grant?.escalation || grant.escalation.mode === "none") return basePercent;
  const yearIndex = grantYearIndex(grant, turn);
  const factor = escalationFactorForYear(grant.escalation, yearIndex, {
    baselineEconomicRate: grant.baselineEconomicRate,
    annualEconomicRates: grant.annualEconomicRates,
  });
  return Math.min(maxSupplyPercent, Math.round(basePercent * factor));
}
