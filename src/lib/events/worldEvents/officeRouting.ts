import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { EventDeciderRole } from "@/lib/db/types/events";
import { getHeadOfGovernmentCharacterId } from "@/lib/api/headOfGovernment";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import {
  FOREIGN_AFFAIRS_POSITION_BY_COUNTRY,
  TRADE_MINISTER_POSITION_BY_COUNTRY,
} from "@/lib/constants/internationalOrganizations";
import { DEFENSE_POSITION_BY_COUNTRY } from "@/lib/constants/military";
import { ENERGY_POSITION_BY_COUNTRY } from "@/lib/constants/cabinetEnergy";
import { resolveFinancePosition } from "@/lib/constants/cabinetMonetary";
import { ESTATE_PORTFOLIO_BY_COUNTRY } from "@/lib/constants/cabinetEstatesTables";

/**
 * Resolves the country-specific cabinet `positionId` responsible for an event
 * `deciderRole`, or `null` when handled directly by the head of government or
 * when this country has no matching portfolio seat.
 */
export function resolveWorldEventPositionId(
  countryId: CountryId,
  deciderRole?: EventDeciderRole
): string | null {
  if (!deciderRole || deciderRole === "executive") return null;
  if (deciderRole === "foreign") return FOREIGN_AFFAIRS_POSITION_BY_COUNTRY[countryId] ?? null;
  if (deciderRole === "finance") return resolveFinancePosition(countryId);
  if (deciderRole === "defense") return DEFENSE_POSITION_BY_COUNTRY[countryId] ?? null;
  if (deciderRole === "energy") return ENERGY_POSITION_BY_COUNTRY[countryId] ?? null;
  if (deciderRole === "commerce") {
    return (
      TRADE_MINISTER_POSITION_BY_COUNTRY[countryId] ??
      findPortfolioPositionId(countryId, deciderRole)
    );
  }
  return findPortfolioPositionId(countryId, deciderRole);
}

function findPortfolioPositionId(countryId: CountryId, portfolio: string): string | null {
  const entries = ESTATE_PORTFOLIO_BY_COUNTRY[countryId];
  if (!entries) return null;
  for (const [positionId, seatPortfolio] of Object.entries(entries)) {
    if (seatPortfolio === portfolio) return positionId;
  }
  return null;
}

/**
 * Resolves the character currently responsible for deciding/receiving a
 * country-scope world event. Routes to the seated minister for `deciderRole`
 * when a human holds that office, falling back to the head of government when
 * the office is vacant, held by an NPP, or absent in that country.
 */
export async function resolveCountryEventDeciderCharacterId(
  db: Db,
  countryId: CountryId,
  deciderRole?: EventDeciderRole
): Promise<ObjectId | null> {
  const positionId = resolveWorldEventPositionId(countryId, deciderRole);
  if (positionId) {
    const holder = await cabinetMembersCollection(db).findOne(
      { countryId, positionId },
      { projection: { characterId: 1 } }
    );
    if (holder?.characterId) {
      return holder.characterId;
    }
  }
  return getHeadOfGovernmentCharacterId(db, countryId);
}
