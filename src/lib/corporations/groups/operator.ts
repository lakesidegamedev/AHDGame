/** Group receiving consent follows the current corporation operator and recorded CEO tenure. */
import type { Corporation } from "@/lib/db/types/corporation";
import type { GroupOperator } from "./rules/participation";
import { isNppOwned } from "@/lib/corporations/nppOwned";

const GROUP_CEO_TENURE_KEY = Symbol("groupCeoTenureKey");

type CorporationWithTenureKey = Corporation & {
  [GROUP_CEO_TENURE_KEY]?: string;
};

/**
 * Attach a projected CEO tenure key to a corporation loaded without its full
 * `ceoHistory` array (e.g., hot turn-engine snapshots) so `groupOperator`
 * produces the exact same `ceoTenureKey` without reading full tenure arrays.
 * Uses an own enumerable symbol so shallow spreads (`{ ...corp }`) preserve it
 * while `JSON.stringify`, `Object.keys`, and BSON serialization ignore it.
 */
export function registerGroupCeoTenureKey(corp: Corporation, tenureKey: string): void {
  (corp as CorporationWithTenureKey)[GROUP_CEO_TENURE_KEY] = tenureKey;
}

export function groupOperator(c: Corporation, rootId: string): GroupOperator {
  const ceoTenureKey =
    c.ceoHistory !== undefined
      ? JSON.stringify([
          c.ceoHistory.length,
          c.ceoHistory.at(-1)?.startTurn ?? null,
          c.ceoHistory.at(-1)?.endTurn ?? null,
        ])
      : ((c as CorporationWithTenureKey)[GROUP_CEO_TENURE_KEY] ?? JSON.stringify([0, null, null]));
  return {
    id: c._id.toString(),
    rootId,
    ceoId: c.ceoId?.toString() ?? "",
    ceoTenureKey,
    userId: c.userId?.toString(),
    operator: isNppOwned(c) ? "npp" : "player",
    vacant: c.ceoVacant === true || !c.ceoId || c.suspended === true,
    stateOwned: !!c.countryOwnerId,
  };
}
