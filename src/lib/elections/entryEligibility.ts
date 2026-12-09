/**
 * Whether a viewer may enter or leave a given race.
 *
 * Extracted from `ElectionCard` so the grouped list and the card cannot drift
 * apart. Duplicating these rules is how a surface ends up offering an "Enter
 * race" button the API then refuses.
 *
 * The API is still the authority: this only decides what to show.
 */

import { RU_1991_ECONOMIC_REGION_POPULATION } from "@/lib/countries/ru/data/ruPopulation1991";
import { isRussianDumaNationalList } from "@/lib/countries/ru/rules/assemblyScope";
import type { CharacterBasic, ElectionDisplay } from "@/lib/db/types/display";
import {
  isElectionTypeEntryBlocked,
  isNationwideDirectExecutiveElection,
} from "@/lib/elections/nationwideExecutive";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

export type EntryAction =
  /** Viewer stands in this race and may pull out. */
  | "withdraw"
  /** Viewer may file for this race. */
  | "enter"
  /** Race type has a spawner but no resolver yet, so it resolves vacant. */
  | "blocked"
  /** Nothing to offer: wrong region, already standing elsewhere, withdrew, or filing shut. */
  | "none";

export interface EntryEligibilityInput {
  election: ElectionDisplay;
  character: CharacterBasic | null;
  /** Region the race sits in, as displayed. */
  stateId: string;
  /** Viewer already stands in THIS race. */
  inThisRace: boolean;
  /** Viewer already stands in some race. */
  inAnyRace: boolean;
  /** Primary countdown has run out, taken from the game clock. */
  primaryEnded: boolean;
}

export function resolveEntryAction({
  election,
  character,
  stateId,
  inThisRace,
  inAnyRace,
  primaryEnded,
}: EntryEligibilityInput): EntryAction {
  if (!character) return "none";
  // The withdrawal API rejects terminal elections. Do not render a button
  // that can only fail while resolution is catching up with the list view.
  if (
    election.status === "completed" ||
    election.status === "resolved" ||
    election.status === "cancelled"
  )
    return "none";
  if (inThisRace) return "withdraw";
  // Withdrawing bars re-entry into the same election; the enter route refuses it.
  if (election.viewerWithdrew) return "none";
  if (isElectionTypeEntryBlocked(election.electionType)) return "blocked";

  const isHomeState = character.homeState === stateId;
  // Nationwide executive races (president, uachtaran) live under state=countryId
  // and aren't tied to any single home region, so any character from the
  // matching country may enter.
  const isEligibleNationwideExecutive =
    !!character.countryId &&
    isNationwideDirectExecutiveElection(election.electionType, election.state, character.countryId);

  const isEligibleDumaList =
    countryHasFeature("ruElections", character.countryId) &&
    Object.prototype.hasOwnProperty.call(RU_1991_ECONOMIC_REGION_POPULATION, character.homeState) &&
    character.party !== "independent" &&
    !!character.party &&
    isRussianDumaNationalList(election);

  if (!isHomeState && !isEligibleNationwideExecutive && !isEligibleDumaList) return "none";
  if (inAnyRace) return "none";
  if (primaryEnded) return "none";

  return "enter";
}
