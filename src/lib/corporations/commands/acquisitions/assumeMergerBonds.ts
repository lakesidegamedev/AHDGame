import type { Db } from "mongodb";
import { withSessionDb } from "@/lib/db/sessionDb";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type { AcquisitionSettlement } from "@/lib/db/types/acquisitionSettlement";
import type { Corporation } from "@/lib/db/types/corporation";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { markAcquisitionProgress } from "./acquisitionSettlement";
import {
  activeMergerBonds,
  pinAcquisitionBondManifest,
  planActiveMergerBonds,
} from "./bondManifest";

export async function mergerBondRefusal(db: Db, target: Corporation, buyer: Corporation) {
  if (target.primaryUnderwritingIncomingFunding || target.headquartersRelocationBondFunding) {
    return "The target has a pending funding settlement. Let it complete before merging.";
  }
  const bonds = await bondsCollection(db).find(activeMergerBonds(target._id)).toArray();
  const plan = planActiveMergerBonds(bonds, buyer._id);
  return plan.ok ? null : `The target’s bonds cannot transfer yet. ${plan.reason}.`;
}

/** Debt, cancellation of the buyer's own units, and issuer retirement commit together. */
export async function assumeMergerBondsAndDeleteTarget(
  db: Db,
  settlement: AcquisitionSettlement,
  target: Corporation,
  buyer: Corporation,
  now: Date
): Promise<boolean> {
  if (
    !(await bondsCollection(db).findOne(activeMergerBonds(target._id), { projection: { _id: 1 } }))
  ) {
    return false;
  }
  return withSessionDb(db, async (tx) => {
    const current = await corporationsCollection(tx).findOne({
      _id: target._id,
      acquisitionSettlementId: settlement._id,
      primaryUnderwritingIncomingFunding: { $exists: false },
      headquartersRelocationBondFunding: { $exists: false },
    });
    if (!current) throw new Error("The merger issuer changed or has new funding in flight.");
    const acquirer = await corporationsCollection(tx).updateOne(
      { _id: buyer._id, acquisitionSettlementId: { $exists: false } },
      { $inc: { currencySettlementRevision: 1 } }
    );
    if (acquirer.matchedCount !== 1)
      throw new Error("The acquiring company is no longer available.");
    const game = await gameStateCollection(tx).findOne(
      { _id: "current" },
      { projection: { worldEpochId: 1 } }
    );
    if (!game?.worldEpochId) throw new Error("Cannot verify the merger’s world.");
    const result = await pinAcquisitionBondManifest(
      tx,
      {
        worldEpochId: game.worldEpochId,
        offerId: settlement._id,
        targetId: target._id,
        buyerId: buyer._id,
        priceAnchor: settlement.priceAnchor,
        priceInAcquirerCapital: settlement.priceInAcquirerCapital,
        acquirerCurrency: settlement.acquirerCurrency,
        targetCurrency: settlement.targetCurrency,
      },
      true
    );
    if (!result.ok) throw new Error(result.reason);
    const bonds = bondsCollection(tx);
    for (const entry of result.manifest.bonds) {
      const original = entry.original;
      const changed = await bonds.updateOne(
        { _id: original._id, ...activeMergerBonds(target._id), updatedAt: original.updatedAt },
        {
          $set: {
            corporationId: buyer._id,
            issuerName: buyer.name,
            originalIssuerName: original.originalIssuerName ?? original.issuerName ?? target.name,
            totalIssued: entry.remainingTotalIssued,
            holders: entry.remainingHolders,
            unsoldUnits: 0,
            matured: entry.remainingTotalIssued === 0,
            ...(original.qeSupportRatio != null && {
              qeSupportRatio:
                entry.remainingTotalIssued > 0
                  ? ((original.centralBankHoldings ?? 0) * BOND_UNIT_FACE_VALUE) /
                    entry.remainingTotalIssued
                  : 0,
            }),
            updatedAt: now,
          },
        }
      );
      if (changed.matchedCount !== 1) throw new Error("A merger bond changed before transfer.");
    }
    const deleted = await corporationsCollection(tx).deleteOne({
      _id: target._id,
      acquisitionSettlementId: settlement._id,
    });
    if (deleted.deletedCount !== 1) throw new Error("The merger issuer changed before retirement.");
    await markAcquisitionProgress(tx, settlement._id, { shellDeleted: true });
    return true;
  });
}
