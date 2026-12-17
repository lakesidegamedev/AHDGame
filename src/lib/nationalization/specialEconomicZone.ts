import type { Db } from "mongodb";
import { ApiError } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getCabinetSettingsCollection } from "@/lib/db/collections/cabinetSettings";
import type { Corporation } from "@/lib/db/types/corporation";

const ZONE_COUNTRY = COUNTRY_CONFIGS.CN.id;
const ZONE_OFFICE = "minister_of_commerce";
export const ZONE_NATIONALIZATION_ERROR =
  "Foreign operations in the Special Economic Zone are protected from nationalization.";

export class SpecialEconomicZoneProtectionError extends ApiError {
  constructor() {
    super(403, ZONE_NATIONALIZATION_ERROR);
  }
}

export function isSpecialEconomicZoneOffice(countryId: CountryId, positionId: string): boolean {
  return countryId === ZONE_COUNTRY && positionId === ZONE_OFFICE;
}

export async function activeSpecialEconomicZone(db: Db, hostCountryId: CountryId) {
  if (hostCountryId !== ZONE_COUNTRY) return null;
  const setting = await getCabinetSettingsCollection(db).findOne(
    { _id: `${hostCountryId}_${ZONE_OFFICE}` },
    { projection: { targetRegionId: 1 } }
  );
  return setting?.targetRegionId ?? null;
}

type SiteLocation = { countryId?: string; stateId: string };

export function isProtectedZoneSite(
  zoneRegionId: string | null,
  owner: Pick<Corporation, "countryId">,
  site: SiteLocation
): boolean {
  return (
    zoneRegionId !== null &&
    (!site.countryId || site.countryId === ZONE_COUNTRY) &&
    site.stateId === zoneRegionId &&
    !!owner.countryId &&
    owner.countryId !== ZONE_COUNTRY
  );
}

/** Absorption of a whole foreign firm also divests its sites outside the taking country. */
export async function hasProtectedZoneSite(
  db: Db,
  owner: Pick<Corporation, "countryId">,
  sites: readonly SiteLocation[]
): Promise<boolean> {
  if (
    !owner.countryId ||
    owner.countryId === ZONE_COUNTRY ||
    !sites.some((site) => !site.countryId || site.countryId === ZONE_COUNTRY)
  ) {
    return false;
  }
  const zone = await activeSpecialEconomicZone(db, ZONE_COUNTRY);
  return sites.some((site) => isProtectedZoneSite(zone, owner, site));
}
