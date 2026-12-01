import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import { foreignOperationsRestrictionsCollection } from "@/lib/db/repositories/foreignOperationsRestrictions";

function restrictionPrefix(hostCountryId: CountryId, sectorType: OperatingSectorType): string {
  return `${hostCountryId}:${sectorType}:`;
}

/** A single active record per host, industry and named company. */
export function foreignOperationsRestrictionId(
  hostCountryId: CountryId,
  sectorType: OperatingSectorType,
  corporationId: ObjectId
): string {
  return restrictionPrefix(hostCountryId, sectorType) + corporationId.toHexString();
}

/** Query through the default primary-key index without loading other markets. */
export function activeForeignOperationsRestrictions(
  db: Db,
  input: { hostCountryId: CountryId; sectorType: OperatingSectorType; currentTurn: number }
) {
  const prefix = restrictionPrefix(input.hostCountryId, input.sectorType);
  return foreignOperationsRestrictionsCollection(db)
    .find({
      _id: { $gte: prefix, $lt: `${prefix}\uffff` },
      hostCountryId: input.hostCountryId,
      sectorType: input.sectorType,
      $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gt: input.currentTurn } }],
    })
    .toArray();
}

/** Load a bounded set of host markets in one indexed query. */
export function activeForeignOperationsRestrictionsForHosts(
  db: Db,
  input: {
    hostCountryIds: readonly CountryId[];
    sectorType: OperatingSectorType;
    currentTurn: number;
  }
) {
  const prefixes = [...new Set(input.hostCountryIds)].map((id) =>
    restrictionPrefix(id, input.sectorType)
  );
  if (prefixes.length === 0) return Promise.resolve([]);
  return foreignOperationsRestrictionsCollection(db)
    .find({
      $and: [
        { $or: prefixes.map((prefix) => ({ _id: { $gte: prefix, $lt: `${prefix}\uffff` } })) },
        { $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gt: input.currentTurn } }] },
      ],
      sectorType: input.sectorType,
      hostCountryId: { $in: [...new Set(input.hostCountryIds)] },
    })
    .toArray();
}

/** Read only the host/industry pairs touched by an acquisition. */
export function activeForeignOperationsRestrictionsForMarkets(
  db: Db,
  input: {
    markets: readonly { hostCountryId: CountryId; sectorType: OperatingSectorType }[];
    currentTurn: number;
  }
) {
  const prefixes = [
    ...new Set(
      input.markets.map((market) => restrictionPrefix(market.hostCountryId, market.sectorType))
    ),
  ];
  if (!prefixes.length) return Promise.resolve([]);
  return foreignOperationsRestrictionsCollection(db)
    .find({
      $and: [
        { $or: prefixes.map((prefix) => ({ _id: { $gte: prefix, $lt: `${prefix}\uffff` } })) },
        { $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gt: input.currentTurn } }] },
      ],
    })
    .toArray();
}
