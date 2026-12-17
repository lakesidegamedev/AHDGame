/** Group economic work is opt-in; disabled worlds perform no added group reads or forecast writes. */
import type { Db, AnyBulkWriteOperation } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import type { MarketContext } from "@/lib/market/marketContext";
import {
  corporationWithReservedHoldings,
  type ReservedCorporatePosition,
} from "@/lib/corporations/reservedCorporateHoldings";
import {
  resolveFormalizedGroups,
  resolveGroupRows,
} from "@/lib/corporations/groups/groupMembership";
import type { CorporationLookups } from "./types";

/** Match the supply query's projection. The full turn rows also carry
 * pending issuance and registered reservations. Passing those through
 * would change voting power or count shares listed for sale twice. */
export function supplyGroupSnapshot(
  corporations: readonly Corporation[],
  reservedByTarget: ReadonlyMap<string, ReservedCorporatePosition[]>
) {
  const groups = resolveGroupRows(
    corporations.map((corp) => {
      const reserved = reservedByTarget.get(corp._id.toString());
      return {
        _id: corp._id,
        shareholders: reserved?.length
          ? corporationWithReservedHoldings(corp, reserved).shareholders
          : corp.shareholders,
        totalShares: corp.totalShares,
        superShareMultiplier: corp.superShareMultiplier,
        subsidiaryFormalizedAtTurn: corp.subsidiaryFormalizedAtTurn,
        countryOwnerId: corp.countryOwnerId,
        suspended: corp.suspended,
        ceoVacant: corp.ceoVacant,
        ceoId: corp.ceoId,
      };
    })
  );
  return {
    ...groups,
    eligibleManagementRoots: groups.eligibleManagementRoots ?? new Set<string>(),
    parentControlByCorpId: new Map<string, { corporationId: string; votingPercent: number }>(),
  };
}

export async function configureGroupSupply(
  db: Db,
  market: MarketContext,
  enabled: boolean,
  opening?: ReturnType<typeof supplyGroupSnapshot>
) {
  market.groupSupplyEnabled = market.plantsEnabled && enabled;
  if (!market.groupSupplyEnabled) return undefined;
  return opening ?? resolveFormalizedGroups(db, { includeReserved: true });
}

export function groupForecastWriteOps(
  market: MarketContext,
  lookups: CorporationLookups
): AnyBulkWriteOperation<Corporation>[] {
  return [...(market.groupSupplyForecastByRoot ?? [])].flatMap(([id, basis]) => {
    const root = lookups.corpById.get(id);
    return root
      ? [
          {
            updateOne: { filter: { _id: root._id }, update: { $set: { groupSupplyBasis: basis } } },
          },
        ]
      : [];
  });
}
