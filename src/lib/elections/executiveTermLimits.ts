import { type CountryId } from "@/lib/constants/countriesCore";
import { getCountryClientConfig } from "@/lib/constants/countryClientConfig";
import type { Character } from "@/lib/db/types/character";

/**
 * Term snapshot for anyone who can run for the executive. Player characters
 * carry career history and stored terms; NPPs carry stored terms only (seeded
 * prior terms for a real incumbent plus terms won in game), so the same limit
 * applies to both.
 */
type CharacterExecutiveTermSnapshot = Pick<Character, "careerHistory" | "executiveTermsServed">;

function getHistoricalExecutiveTermsServed(
  character: CharacterExecutiveTermSnapshot,
  countryId: CountryId
): number {
  const officeKey = getCountryClientConfig(countryId).executiveTermLimit?.officeKey;
  if (!officeKey) return 0;
  return (
    character.careerHistory?.filter(
      (event) =>
        event.office?.type === officeKey &&
        (event.type === "appointed" || event.type === "elected") &&
        (event.partyCountryId === countryId || event.partyCountryId == null)
    ).length ?? 0
  );
}

export function getExecutiveTermsServed(
  character: CharacterExecutiveTermSnapshot,
  countryId: CountryId
): number {
  const storedTerms = character.executiveTermsServed?.[countryId] ?? 0;
  const historicalTerms = getHistoricalExecutiveTermsServed(character, countryId);
  return Math.max(storedTerms, historicalTerms);
}

/**
 * Served executive terms that do not count toward the cap: a founding (cycle 0)
 * term, and a short partial term succeeded to with half the term or less
 * remaining (flagged `shortPartialTerm` on the succession event, the US 22nd
 * Amendment rule). Both still count as served for display.
 */
function getExcludedExecutiveTerms(
  character: CharacterExecutiveTermSnapshot,
  countryId: CountryId
): number {
  const officeKey = getCountryClientConfig(countryId).executiveTermLimit?.officeKey;
  if (!officeKey) return 0;
  return (
    character.careerHistory?.filter(
      (event) =>
        (event.foundingTerm === true || event.shortPartialTerm === true) &&
        event.office?.type === officeKey &&
        (event.type === "appointed" || event.type === "elected") &&
        (event.partyCountryId === countryId || event.partyCountryId == null)
    ).length ?? 0
  );
}

function getExecutiveTermsCountedTowardLimit(
  character: CharacterExecutiveTermSnapshot,
  countryId: CountryId
): number {
  return Math.max(
    0,
    getExecutiveTermsServed(character, countryId) - getExcludedExecutiveTerms(character, countryId)
  );
}

export function getExecutiveTermLimit(countryId: CountryId): number | null {
  return getCountryClientConfig(countryId).executiveTermLimit?.maxTermsPerCharacter ?? null;
}

export function hasReachedExecutiveTermLimit(
  character: CharacterExecutiveTermSnapshot,
  countryId: CountryId
): boolean {
  const maxTerms = getExecutiveTermLimit(countryId);
  return maxTerms !== null && getExecutiveTermsCountedTowardLimit(character, countryId) >= maxTerms;
}

export function incrementExecutiveTermsServedUpdate(
  character: CharacterExecutiveTermSnapshot,
  countryId: CountryId
): Record<string, number> {
  return {
    [`executiveTermsServed.${countryId}`]: getExecutiveTermsServed(character, countryId) + 1,
  };
}
