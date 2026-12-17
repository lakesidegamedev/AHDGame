import type { Db, ObjectId, WithId } from "mongodb";
import { billsCollection } from "@/lib/db/repositories/bills";
import type { Bill, CorporateOperatingLimitProvision } from "@/lib/db/types/legislation";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporationsClient";
import type { CountryId } from "@/lib/constants/countriesCore";
import {
  CORPORATE_OPERATING_LIMIT_PERCENT,
  CORPORATE_OPERATING_LIMIT_TURNS,
  operatingLimitForSite,
  type CorporateOperatingLimit,
} from "../rules/corporateOperatingLimits";

export async function stampCorporateOperatingLimitStart(db: Db, billId: ObjectId, turn: number) {
  await billsCollection(db).updateOne(
    { _id: billId, status: "signed", corporateOperatingLimitStartsTurn: { $exists: false } },
    { $set: { corporateOperatingLimitStartsTurn: turn + 1 } }
  );
}

type OperatingLimitBill = WithId<
  Pick<Bill, "countryId" | "corporateOperatingLimitStartsTurn" | "provisions">
>;

/** One indexed read per production turn, or a country-scoped read on the site page. */
export async function loadCorporateOperatingLimits(
  db: Db,
  turn: number,
  hostCountryId?: CountryId
): Promise<CorporateOperatingLimit[]> {
  const bills = await billsCollection(db)
    .find<OperatingLimitBill>(
      {
        status: "signed",
        "provisions.type": "corporate_operating_limit",
        corporateOperatingLimitStartsTurn: {
          $gt: turn - CORPORATE_OPERATING_LIMIT_TURNS,
          $lte: turn,
        },
        ...(hostCountryId ? { countryId: hostCountryId } : {}),
      },
      { projection: { countryId: 1, corporateOperatingLimitStartsTurn: 1, provisions: 1 } }
    )
    .toArray();
  const limits: CorporateOperatingLimit[] = [];
  for (const bill of bills) {
    const startsTurn = bill.corporateOperatingLimitStartsTurn;
    if (!bill.countryId || startsTurn == null) continue;
    for (const provision of bill.provisions ?? []) {
      if (provision.type !== "corporate_operating_limit") continue;
      limits.push({
        billId: bill._id.toHexString(),
        hostCountryId: bill.countryId,
        corporationId: provision.targetCorporationId.toHexString(),
        sectorType: provision.sectorType,
        startsTurn,
        expiresTurn: startsTurn + CORPORATE_OPERATING_LIMIT_TURNS,
      });
    }
  }
  return limits;
}

/** The production snapshot, never the owner's stored capacity choice. */
const regulatedSnapshots = new WeakSet<CorporateSector>();

export function applyCorporateOperatingLimits(
  sites: readonly CorporateSector[],
  corporations: readonly Corporation[],
  hostByRegion: ReadonlyMap<string, string>,
  limits: readonly CorporateOperatingLimit[],
  turn: number
): ReadonlyMap<string, CorporateOperatingLimit> | undefined {
  if (limits.length === 0) return undefined;
  const limitsBySite = new Map<string, CorporateOperatingLimit>();
  const byCorporation = new Map<string, CorporateOperatingLimit[]>();
  for (const limit of limits) {
    const matching = byCorporation.get(limit.corporationId);
    if (matching) matching.push(limit);
    else byCorporation.set(limit.corporationId, [limit]);
  }
  const headquarters = new Map<string, string>();
  for (const corporation of corporations) {
    const id = corporation._id.toHexString();
    if (byCorporation.has(id)) headquarters.set(id, corporation.countryId);
  }
  for (const sector of sites) {
    if (!sector.corporationId) continue;
    const corporationId = sector.corporationId.toHexString();
    const matching = byCorporation.get(corporationId);
    const headquartersCountryId = headquarters.get(corporationId);
    const hostCountryId = hostByRegion.get(sector.stateId) ?? sector.countryId;
    if (!matching || !headquartersCountryId || !hostCountryId) continue;
    const limit = operatingLimitForSite(
      matching,
      { corporationId, headquartersCountryId, hostCountryId, sectorType: sector.sectorType },
      turn
    );
    if (limit) {
      sector.activeCapacityPercent = Math.min(
        sector.activeCapacityPercent ?? 100,
        CORPORATE_OPERATING_LIMIT_PERCENT
      );
      regulatedSnapshots.add(sector);
      limitsBySite.set(sector._id.toHexString(), limit);
    }
  }
  return limitsBySite;
}

export function isOperatingCapacityRestricted(sector: CorporateSector): boolean {
  return regulatedSnapshots.has(sector);
}

export function describeCorporateOperatingLimit(provision: CorporateOperatingLimitProvision) {
  const scope = provision.sectorType
    ? OPERATING_SECTOR_TYPE_LABELS[provision.sectorType]
    : "all industries";
  return `Cap ${provision.targetCorporationName} at ${CORPORATE_OPERATING_LIMIT_PERCENT}% active plant capacity in ${scope} for ${CORPORATE_OPERATING_LIMIT_TURNS} turns.`;
}
