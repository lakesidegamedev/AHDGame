import type { CountryId } from "@/lib/constants/countriesCore";
import { PREFIXED_REGION_ID_COUNTRIES } from "@/lib/constants/countriesCore";
import { getOfficeCountry } from "@/lib/utils/politics";
import { getOfficeLabel, type OfficeLike } from "@/lib/utils/officeTitle";

/** Minimal career-history event shape needed to resolve its country and title. */
type CareerOfficeEvent = {
  office?: OfficeLike | null;
  officeLabel?: string;
  partyCountryId?: string;
};

/**
 * Country where a career-history event took place.
 *
 * A character who changes country keeps career events from the old country, so
 * the character's current `countryId` is only the last resort. The event's own
 * party country is the strongest signal, then a country-prefixed region id
 * (CA_AB -> CA), then an office type that belongs to one country.
 */
export function getCareerEventCountryId(
  event: Pick<CareerOfficeEvent, "office" | "partyCountryId">,
  fallbackCountryId?: CountryId
): CountryId | undefined {
  if (event.partyCountryId) return event.partyCountryId as CountryId;
  const state = event.office?.state;
  if (state) {
    const separator = state.indexOf("_");
    if (separator > 0) {
      const prefix = state.slice(0, separator).toUpperCase() as CountryId;
      if (PREFIXED_REGION_ID_COUNTRIES.has(prefix)) return prefix;
    }
  }
  const officeCountry = getOfficeCountry(event.office?.type);
  if (officeCountry) return officeCountry;
  return fallbackCountryId;
}

/**
 * Resolve every career event's office label in the country where the office was
 * held, rather than the character's current country.
 */
export function resolveCareerHistoryLabels<T extends CareerOfficeEvent>(
  careerHistory: readonly T[] | undefined,
  fallbackCountryId?: CountryId
): T[] {
  return (careerHistory ?? []).map((event) =>
    event.office
      ? {
          ...event,
          officeLabel: getOfficeLabel(
            event.office,
            getCareerEventCountryId(event, fallbackCountryId)
          ),
        }
      : event
  );
}
