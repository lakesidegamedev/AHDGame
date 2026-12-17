import type { Db } from "mongodb";
import type { AcquisitionOffer, AcquisitionOfferStatus } from "@/lib/db/types/acquisitionOffer";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { acquisitionOffersCollection } from "@/lib/db/repositories/acquisitionOffers";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import {
  compensateAcquisitionSettlement,
  loadAcquisitionSettlement,
} from "./acquisitionSettlement";

type ResolveOfferResult = { ok: false; error: string; status: number } | { ok: true };

/**
 * Close a pending acquisition offer and compensate any in-progress settlement
 * holding acquirer funds or a target settlement claim.
 */
export async function resolveAcquisitionOfferStatus(
  db: Db,
  offer: AcquisitionOffer,
  status: Extract<AcquisitionOfferStatus, "rejected" | "withdrawn" | "expired">,
  currentTurn: number
): Promise<ResolveOfferResult> {
  return withAtomicResult(db, (txDb) =>
    resolveAcquisitionOfferStatusInTransaction(txDb, offer, status, currentTurn)
  );
}

async function resolveAcquisitionOfferStatusInTransaction(
  db: Db,
  offer: AcquisitionOffer,
  status: Extract<AcquisitionOfferStatus, "rejected" | "withdrawn" | "expired">,
  currentTurn: number
): Promise<ResolveOfferResult> {
  if (offer.status !== "pending")
    return { ok: false, error: "This offer is no longer open", status: 409 };
  const claim = await acquisitionOffersCollection<AcquisitionOffer>(db).updateOne(
    { _id: offer._id, status: "pending" },
    { $set: { status, resolvedAtTurn: currentTurn, updatedAt: new Date() } }
  );
  if (claim.matchedCount === 0)
    return { ok: false, error: "This offer is no longer open", status: 409 };
  // Compensate any in-progress settlement before closing so acquirer cash and
  // the target claim are never stranded without an executor.
  const settlement = await loadAcquisitionSettlement(db, offer._id);
  if (settlement && settlement.status === "in_progress") {
    await compensateAcquisitionSettlement(db, settlement, {
      targetHex: offer.targetCorporationId.toString(),
      turn: currentTurn,
      now: new Date(),
      reason: `offer ${status} while a settlement held funds`,
    });
    await corporationsCollection(db).updateOne(
      { _id: offer.targetCorporationId, acquisitionSettlementId: offer._id },
      { $unset: { acquisitionSettlementId: "" }, $set: { updatedAt: new Date() } }
    );
  }
  return { ok: true };
}
