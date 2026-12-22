import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { Bill } from "@/lib/db/types/legislation";
import { statesCollection } from "@/lib/db/repositories/states";
import { inferCountryIdFromStateId } from "@/lib/congress/rules/inferCountryId";

export { inferCountryIdFromStateId };

/**
 * Authoritative country for a bill: prefer persisted `bill.countryId`, else state row, else pseudo-state / legacy fallback.
 */
export async function resolveBillCountryId(
  db: Db,
  bill: Pick<Bill, "countryId" | "stateId">
): Promise<CountryId> {
  if (bill.countryId) return bill.countryId;

  const sid = bill.stateId;
  if (sid) {
    const inferred = inferCountryIdFromStateId(sid);
    if (inferred) return inferred;

    const state = await statesCollection(db).findOne(
      { _id: sid },
      { projection: { countryId: 1 } }
    );
    if (state?.countryId) return state.countryId;
  }

  // Legacy US Congress bills: real state abbreviations only, no countryId field
  return "US";
}
