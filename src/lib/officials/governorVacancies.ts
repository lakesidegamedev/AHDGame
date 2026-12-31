import type { CountryId } from "@/lib/constants/countriesCore";
import { resolveExecutiveOffice } from "@/lib/states/regionalExecutive";

export interface GovernorVacancy {
  /** Region id, e.g. `"NJ"` or `"CA_ON"`. */
  state: string;
  countryId: CountryId;
}

interface StateRow {
  _id?: string | null;
  countryId?: string | null;
}

interface GovernorOfficialRow {
  state?: string | null;
  countryId?: string | null;
}

/**
 * Vacant governor seats listed under "Governors" on `/officials`.
 *
 * A region's code lives in `states._id` (the collection has no `abbreviation`
 * field). Only regions whose country elects a governor-type regional executive
 * count, and seats are matched on `countryId:regionId` because region ids can
 * repeat across countries.
 */
export function buildGovernorVacancies(
  states: readonly StateRow[],
  governorOfficials: readonly GovernorOfficialRow[]
): GovernorVacancy[] {
  const seated = new Set<string>();
  for (const official of governorOfficials) {
    if (typeof official.state !== "string" || official.state.length === 0) continue;
    const country =
      typeof official.countryId === "string" && official.countryId.length > 0
        ? official.countryId.toUpperCase()
        : "US";
    seated.add(`${country}:${official.state.toUpperCase()}`);
  }

  const vacancies: GovernorVacancy[] = [];
  for (const state of states) {
    if (typeof state._id !== "string" || state._id.length === 0) continue;
    if (typeof state.countryId !== "string" || state.countryId.length === 0) continue;
    const countryId = state.countryId.toUpperCase() as CountryId;
    const office = resolveExecutiveOffice(countryId, state._id);
    if (!office || office.officeType !== "governor") continue;
    if (seated.has(`${countryId}:${state._id.toUpperCase()}`)) continue;
    vacancies.push({ state: state._id, countryId });
  }
  return vacancies;
}
