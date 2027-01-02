import type { OperatingSectorType } from "@/lib/constants/corporationsClient";

export const CORPORATE_OPERATING_LIMIT_PERCENT = 75;
export const CORPORATE_OPERATING_LIMIT_TURNS = 24;

/** What a plant may run at once its owner's country and its host are fully sanctioning each other. */
export const SANCTIONED_PLANT_CAPACITY_PERCENT = 50;
/** One game day to sell or wind down before sanctions slow existing plants. */
export const SANCTIONED_PLANT_GRACE_TURNS = 24;

interface OperatingLimitTerms {
  /** The law behind the limit. Absent when a minister acted on the company's licence. */
  billId?: string;
  capacityPercent: number;
  hostCountryId: string;
  sectorType?: OperatingSectorType;
  startsTurn: number;
  expiresTurn: number;
}

/** A limit names one company, or every company from a sanctioned country. */
export type CorporateOperatingLimit = OperatingLimitTerms &
  (
    | { corporationId: string; headquartersCountryId?: undefined }
    | { headquartersCountryId: string; corporationId?: undefined }
  );

export function operatingLimitForSite(
  limits: readonly CorporateOperatingLimit[],
  site: {
    corporationId: string;
    headquartersCountryId: string;
    hostCountryId: string;
    sectorType: OperatingSectorType;
  },
  turn: number
): CorporateOperatingLimit | undefined {
  if (site.headquartersCountryId === site.hostCountryId) return undefined;
  let strictest: CorporateOperatingLimit | undefined;
  for (const limit of limits) {
    if (
      (limit.corporationId == null
        ? limit.headquartersCountryId === site.headquartersCountryId
        : limit.corporationId === site.corporationId) &&
      limit.hostCountryId === site.hostCountryId &&
      (limit.sectorType == null || limit.sectorType === site.sectorType) &&
      limit.startsTurn <= turn &&
      turn < limit.expiresTurn &&
      (strictest == null ||
        limit.capacityPercent < strictest.capacityPercent ||
        (limit.capacityPercent === strictest.capacityPercent &&
          limit.expiresTurn > strictest.expiresTurn))
    ) {
      strictest = limit;
    }
  }
  return strictest;
}
