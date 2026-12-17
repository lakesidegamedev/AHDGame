import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import {
  OPERATING_SECTOR_TYPES,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { statesCollection } from "@/lib/db/repositories/states";
import type { CorporateOperatingLimitProvision } from "@/lib/db/types/legislation";

type Validation =
  | { ok: true; provision: CorporateOperatingLimitProvision }
  | { ok: false; status: number; error: string };

export async function validateCorporateOperatingLimit(
  db: Db,
  hostCountryId: CountryId,
  input: { targetCorporationId?: unknown; sectorType?: unknown }
): Promise<Validation> {
  if (
    typeof input.targetCorporationId !== "string" ||
    !ObjectId.isValid(input.targetCorporationId)
  ) {
    return { ok: false, status: 400, error: "Select a valid corporation." };
  }
  const sectorType = input.sectorType as OperatingSectorType | undefined;
  if (sectorType !== undefined && !OPERATING_SECTOR_TYPES.includes(sectorType)) {
    return { ok: false, status: 400, error: "Select a valid industry." };
  }
  const targetCorporationId = new ObjectId(input.targetCorporationId);
  const corporation = await corporationsCollection(db).findOne(
    { _id: targetCorporationId },
    { projection: { countryId: 1, name: 1 } }
  );
  if (!corporation?.countryId || corporation.countryId === hostCountryId) {
    return { ok: false, status: 400, error: "Select a corporation headquartered abroad." };
  }
  const sites = await corporateSectorsCollection(db)
    .find({ corporationId: targetCorporationId, ...(sectorType ? { sectorType } : {}) })
    .project<{ stateId: string; countryId?: string }>({ stateId: 1, countryId: 1 })
    .toArray();
  const regions = await statesCollection(db)
    .find({ _id: { $in: [...new Set(sites.map((site) => site.stateId))] } })
    .project<{ _id: string; countryId?: string }>({ countryId: 1 })
    .toArray();
  const countryByRegion = new Map(regions.map((region) => [region._id, region.countryId]));
  if (
    !sites.some((site) => (countryByRegion.get(site.stateId) ?? site.countryId) === hostCountryId)
  ) {
    return {
      ok: false,
      status: 400,
      error: "The corporation has no sites in the selected country and industry.",
    };
  }
  return {
    ok: true,
    provision: {
      type: "corporate_operating_limit",
      targetCorporationId,
      targetCorporationName: corporation.name,
      ...(sectorType ? { sectorType } : {}),
    },
  };
}
