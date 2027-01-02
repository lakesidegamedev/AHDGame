import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import {
  corporationWithReservedHoldings,
  loadReservedCorporatePositionsByTarget,
} from "@/lib/corporations/reservedCorporateHoldings";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

/**
 * For any corp formalized as a subsidiary, if no corporation controls >50% voting
 * power anymore, clear the formalization marker, dividend-floor and
 * auto-fund fields (prevents zombie subsidiaries). Also clears a stale
 * dividend floor or auto-fund rule whose setter no longer controls >50%.
 *
 * Callers gate this on the feature flag. Returns the number of corporations updated.
 */
export async function cleanupZombieSubsidiaries(
  db: Db,
  corps: Corporation[],
  now: Date
): Promise<number> {
  const ops: AnyBulkWriteOperation<Corporation>[] = [];
  const reservedByTarget = await loadReservedCorporatePositionsByTarget(db);
  for (const corp of corps) {
    const isFormalized = corp.subsidiaryFormalizedAtTurn != null;
    const hasFloor = corp.parentDividendFloorSetByCorpId != null;
    const hasAutoFund = corp.parentAutoFund != null;
    if (!isFormalized && !hasFloor && !hasAutoFund) continue;

    const reserved = reservedByTarget.get(corp._id.toString()) ?? [];
    const controller = getControllingCorporateParent(
      corporationWithReservedHoldings(corp, reserved)
    );

    if (isFormalized && !controller) {
      // Nobody controls >50% — dissolve the managed relationship entirely.
      ops.push({
        updateOne: {
          filter: { _id: corp._id },
          update: {
            $unset: {
              subsidiaryFormalizedAtTurn: "",
              parentDividendFloorPct: "",
              parentDividendFloorSetByCorpId: "",
              parentAutoFund: "",
              groupDirection: "",
              groupReceiving: "",
            },
            $set: { updatedAt: now },
          },
        },
      });
      continue;
    }

    // Formalization still valid (someone controls); clear only a stale floor
    // or auto-fund rule whose setter is no longer the controlling parent.
    const staleFloor =
      hasFloor &&
      (!controller || !controller.corporationId.equals(corp.parentDividendFloorSetByCorpId!));
    const staleAutoFund =
      hasAutoFund &&
      (!controller || !controller.corporationId.equals(corp.parentAutoFund!.setByCorpId));
    if (staleFloor || staleAutoFund) {
      ops.push({
        updateOne: {
          filter: { _id: corp._id },
          update: {
            $unset: {
              ...(staleFloor
                ? { parentDividendFloorPct: "", parentDividendFloorSetByCorpId: "" }
                : {}),
              ...(staleAutoFund ? { parentAutoFund: "" } : {}),
            },
            $set: { updatedAt: now },
          },
        },
      });
    }
  }

  if (ops.length === 0) return 0;
  await corporationsCollection(db).bulkWrite(ops);
  return ops.length;
}
