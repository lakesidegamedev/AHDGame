import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { BorrowerPenaltyFields } from "@/lib/banking/rules/loanRecourse";
import {
  OPERATING_SECTOR_TYPES,
  OPERATING_SECTOR_TYPE_LABELS,
} from "@/lib/constants/corporationsClient";
import { getCountryDisplayName } from "@/lib/country/countryDisplayNames";
import { foreignOperationsRestrictionsCollection } from "@/lib/db/repositories/foreignOperationsRestrictions";
import type { ForeignOperationsRestrictionRecord } from "@/lib/db/types/foreignOperationsRestriction";
import { computeCorporateEthicsScore, type EthicsScore } from "./rules/ethicsRanking";
import type { BanJustification, LicenceAction } from "./rules/foreignOperatingLicense";

export type EthicsCorporation = Pick<
  Corporation,
  "_id" | "boardReputation" | "antitrustCase" | "antitrustDivestiture"
> &
  BorrowerPenaltyFields;

/** Live licence actions against one company, across every host. */
export function loadLicenceActions(
  db: Db,
  corporation: Pick<Corporation, "_id">,
  currentTurn: number
): Promise<ForeignOperationsRestrictionRecord[]> {
  return foreignOperationsRestrictionsCollection(db)
    .find({
      corporationId: corporation._id,
      $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gt: currentTurn } }],
    })
    .toArray();
}

export interface LicenceActionView {
  hostName: string;
  action: LicenceAction;
  /** Null when the order covers every industry. */
  industries: string[] | null;
  expiresTurn: number | null;
}

/** One row per order: a country may sign the same order for several industries at once. */
export function viewLicenceActions(
  records: readonly ForeignOperationsRestrictionRecord[],
  preset?: string
): LicenceActionView[] {
  const orders = new Map<string, ForeignOperationsRestrictionRecord[]>();
  for (const record of records) {
    const key = `${record.hostCountryId}:${record.action ?? "restrict"}:${record.expiresTurn ?? ""}`;
    const order = orders.get(key);
    if (order) order.push(record);
    else orders.set(key, [record]);
  }
  return [...orders.values()].map((order) => ({
    hostName: getCountryDisplayName(order[0].hostCountryId, preset),
    action: order[0].action ?? "restrict",
    industries:
      order.length === OPERATING_SECTOR_TYPES.length
        ? null
        : order.map((record) => OPERATING_SECTOR_TYPE_LABELS[record.sectorType]),
    expiresTurn: order[0].expiresTurn ?? null,
  }));
}

export function scoreCorporateEthics(
  corporation: EthicsCorporation,
  licenceActions: readonly ForeignOperationsRestrictionRecord[]
): EthicsScore {
  const byHost = new Map<string, BanJustification>();
  for (const record of licenceActions) {
    const reason = record.justification ?? "commercial";
    if (reason !== "commercial" || !byHost.has(record.hostCountryId))
      byHost.set(record.hostCountryId, reason);
  }
  return computeCorporateEthicsScore({
    ...(corporation.boardReputation == null
      ? {}
      : { boardReputation: corporation.boardReputation }),
    hasAntitrustCase: corporation.antitrustCase != null,
    hasDivestitureOrder: corporation.antitrustDivestiture != null,
    loanDefaults: corporation.loanDefaultCount ?? 0,
    licenceActions: [...byHost.values()],
  });
}
