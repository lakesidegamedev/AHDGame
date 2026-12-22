import type { Election } from "@/lib/db/types/election";
import type { CycleAnchorContext } from "@/lib/elections/cycleAnchorContext";
import { isUKRegionalCouncilMidterm } from "@/lib/countries/uk/elections/regionalCouncilStagger";
import { isUSMidtermElection } from "@/lib/countries/us/elections/midtermTiming";

/** Modest nominal-share counterweight for UK regional council midterms. */
export const MIDTERM_OPPOSITION_MULTIPLIER = 1.05;
/** Counterweight for US midterm / off-presidential general elections. */
export const US_MIDTERM_OPPOSITION_MULTIPLIER = 1.07;

export function isMidtermOppositionBoostEligible(
  election: Election,
  cycleCtx?: CycleAnchorContext
): boolean {
  return (
    isUKRegionalCouncilMidterm({
      countryId: election.countryId,
      electionType: election.electionType,
      state: election.state,
      cycle: election.cycle,
    }) ||
    isUSMidtermElection({
      countryId: election.countryId,
      electionType: election.electionType,
      cycle: election.cycle,
      electionYear: election.electionYear,
      senateClass: election.senateClass,
      chamberClass: election.chamberClass,
      state: election.state,
      ctx: cycleCtx,
    })
  );
}

/** Return the appropriate opposition multiplier for an eligible midterm race. */
export function midtermMultiplierForElection(election: Pick<Election, "electionType">): number {
  return election.electionType === "regionalCouncil"
    ? MIDTERM_OPPOSITION_MULTIPLIER
    : US_MIDTERM_OPPOSITION_MULTIPLIER;
}

/**
 * Apply the boost to every party outside government, including independents.
 * Coalition and confidence partners resolved as governing parties remain
 * neutral. An unresolved/vacant government no-ops instead of boosting all.
 */
export function buildMidtermOppositionModifierByParty(
  governingPartyIds: ReadonlySet<string>,
  partyIdsInRace: ReadonlySet<string>,
  multiplier: number = MIDTERM_OPPOSITION_MULTIPLIER
): Map<string, number> {
  const modifiers = new Map<string, number>();
  if (governingPartyIds.size === 0) return modifiers;
  for (const partyId of partyIdsInRace) {
    if (!governingPartyIds.has(partyId)) {
      modifiers.set(partyId, multiplier);
    }
  }
  return modifiers;
}

export function midtermOppositionModifierToPct(
  modifier: ReadonlyMap<string, number>
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [partyId, multiplier] of modifier) {
    out[partyId] = (multiplier - 1) * 100;
  }
  return out;
}
