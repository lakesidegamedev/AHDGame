import type { OperatingSectorType } from "@/lib/constants/corporationsClient";

export const CORPORATE_OPERATING_LIMIT_PERCENT = 75;
export const CORPORATE_OPERATING_LIMIT_TURNS = 24;

export interface CorporateOperatingLimit {
  billId: string;
  hostCountryId: string;
  corporationId: string;
  sectorType?: OperatingSectorType;
  startsTurn: number;
  expiresTurn: number;
}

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
  let latest: CorporateOperatingLimit | undefined;
  for (const limit of limits) {
    if (
      limit.corporationId === site.corporationId &&
      limit.hostCountryId === site.hostCountryId &&
      (limit.sectorType == null || limit.sectorType === site.sectorType) &&
      limit.startsTurn <= turn &&
      turn < limit.expiresTurn &&
      (latest == null || limit.expiresTurn > latest.expiresTurn)
    ) {
      latest = limit;
    }
  }
  return latest;
}
