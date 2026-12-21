import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { SourcingNetworkDoc } from "@/lib/logistics/sourcingLedger";
import { ownRouteIdentity, resolveSupplyPolicies } from "@/lib/market/internalSupply/rules";
import {
  OWN_TRUCK_HAUL_TITLE,
  ownTruckHaulLabel,
  ownTruckTeuByStateFor,
} from "@/lib/corporations/rules/ownTruckHaul";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { sourcingNetworkLoadCollection } from "@/lib/db/repositories/sourcingNetworkLoad";

export { OWN_TRUCK_HAUL_TITLE, ownTruckHaulLabel, ownTruckTeuByStateFor };

/** Latest turn's own-truck TEU per state for one company, including its group's route. */
export async function loadOwnTruckTeuByState(
  db: Db,
  corporation: Pick<Corporation, "_id">
): Promise<Record<string, number>> {
  const doc = await sourcingNetworkLoadCollection<SourcingNetworkDoc>(db).findOne(
    {},
    { sort: { turn: -1 }, projection: { ownFreightCoveredTeuByState: 1 } }
  );
  const covered = doc?.ownFreightCoveredTeuByState;
  if (!covered) return {};
  const id = corporation._id.toString();
  const routeIds = [id];
  const anyGroup = Object.values(covered).some((r) =>
    Object.keys(r).some((k) => k !== id && k.startsWith("group:"))
  );
  if (anyGroup) {
    const owners = await corporationsCollection(db)
      .find(
        {},
        { projection: { _id: 1, totalShares: 1, shareholders: 1, internalSupplyPolicy: 1 } }
      )
      .toArray();
    const setting = resolveSupplyPolicies(
      owners.map((c) => ({
        id: c._id.toString(),
        totalShares: c.totalShares,
        holders: (c.shareholders ?? []).map((h) => ({
          corporationId: h.corporationId?.toString(),
          shares: h.shares,
        })),
        policy: c.internalSupplyPolicy,
      }))
    ).get(id);
    routeIds.push(ownRouteIdentity(id, setting));
  }
  return ownTruckTeuByStateFor(covered, routeIds);
}
