import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { controllerTransferBarrierError } from "./controllerTransferBarrier";
import { referenceValuation, type ReferenceValuation } from "./referenceValuation";
export {
  referenceValuation,
  referenceValuationAnchor,
  type ReferenceValuation,
} from "./referenceValuation";
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type {
  AcquisitionOffer,
  AcquisitionOfferStatus,
  AcquisitionOutcome,
} from "@/lib/db/types/acquisitionOffer";
import type { MergerReview } from "@/lib/db/types/mergerReview";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { createNotification } from "@/lib/notifications";
import { executeAgreedAcquisition } from "./executeAgreedAcquisition";
import {
  compensateAcquisitionSettlement,
  loadAcquisitionSettlement,
} from "./acquisitionSettlement";
import { acquisitionsBarredByDivestiture } from "@/lib/corporations/mergerReview/gate";
import { checkSubsidiaryAcquisition } from "./subsidiaryOutcome";
import { acquisitionOutcomeOf } from "./rules/subsidiaryOutcome";
import {
  acquisitionBlockedAsNewThisTurn,
  isNppAutoResolvableTarget,
  meetsNppAcquisitionThreshold,
  nppAcquisitionMinimumPrice,
} from "./rules";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { acquisitionOffersCollection } from "@/lib/db/repositories/acquisitionOffers";
import { mergerReviewsCollection } from "@/lib/db/repositories/mergerReviews";
import { logger } from "@/lib/observability/logger";
import { acquisitionSettlementsCollection } from "@/lib/db/repositories/acquisitionSettlements";

export const ACQUISITION_OFFER_DURATION_TURNS = 24;

type Result<T = object> = { ok: false; error: string; status: number } | ({ ok: true } & T);

/**
 * Refuses a player-run deal that would move a company's money to the buyer
 * for less than it holds, or that buys a company founded or floated this turn.
 */
export function playerTargetDealError(
  target: Corporation,
  valuation: ReferenceValuation,
  priceAnchor: number,
  currentTurn: number
): string | null {
  if (acquisitionBlockedAsNewThisTurn(target, currentTurn))
    return "A corporation founded or floated this turn cannot be acquired until next turn.";
  const minimum = valuation.minimumPriceAnchor;
  if (priceAnchor < minimum)
    return (
      `The price must be at least ₳${minimum.toLocaleString("en-US")}, ` +
      `what ${target.name} holds in cash and assets.`
    );
  return null;
}

export type ProposeAcquisitionOfferResult =
  | { ok: false; error: string; status: number }
  | {
      ok: true;
      offerId: ObjectId;
      targetValuationAnchor: number;
      /** False for a human-run target: the offer is pending and waits for Accept. */
      autoAccepted: false;
    }
  | {
      ok: true;
      offerId: ObjectId;
      targetValuationAnchor: number;
      /** True for an AI-run target that met the price gate: already executed. */
      autoAccepted: true;
      sectorsMoved: number;
      priceAnchor: number;
      acquirerName: string;
      targetName: string;
      outcome?: AcquisitionOutcome;
    };

export async function proposeAcquisitionOffer(
  db: Db,
  input: {
    acquirer: Corporation;
    target: Corporation;
    priceAnchor: number;
    proposerCharacterId: ObjectId;
    proposerUserId?: ObjectId;
    currentTurn: number;
    /** Defaults to a merge, the only behavior before subsidiary mode existed. */
    outcome?: AcquisitionOutcome;
  }
): Promise<ProposeAcquisitionOfferResult> {
  const { acquirer, target, priceAnchor, proposerCharacterId, proposerUserId, currentTurn } = input;
  const outcome = acquisitionOutcomeOf(input);
  // Merge offers keep their legacy document shape: no outcome field.
  const outcomeField = outcome === "subsidiary" ? { outcome } : {};

  if (acquirer._id.equals(target._id))
    return { ok: false, error: "A corporation cannot acquire itself", status: 400 };
  if (target.countryOwnerId || target.ownershipState === "stateOwned")
    return { ok: false, error: "State-owned corporations cannot be acquired", status: 400 };
  if (!Number.isFinite(priceAnchor) || priceAnchor <= 0)
    return { ok: false, error: "Offer price must be a positive amount", status: 400 };
  const barred = acquisitionsBarredByDivestiture(acquirer, currentTurn);
  if (barred) return { ok: false, error: barred, status: 403 };

  const existing = await acquisitionOffersCollection<AcquisitionOffer>(db).findOne({
    acquirerCorporationId: acquirer._id,
    targetCorporationId: target._id,
    status: "pending",
  });
  if (existing) {
    if (typeof existing.expiresAtTurn === "number" && currentTurn > existing.expiresAtTurn) {
      await resolveAcquisitionOfferStatus(db, existing, "expired", currentTurn);
    } else {
      // Close any pending offer stranded behind a blocked merger review so
      // refiling is not wedged on a duplicate conflict.
      const blockedReview = await mergerReviewsCollection<MergerReview>(db).findOne(
        {
          acquirerCorporationId: acquirer._id,
          targetCorporationId: target._id,
          status: "blocked",
        },
        { projection: { _id: 1 } }
      );
      if (blockedReview) {
        await resolveAcquisitionOfferStatus(db, existing, "rejected", currentTurn);
      } else {
        return {
          ok: false,
          error: "You already have a pending acquisition offer for this corporation.",
          status: 409,
        };
      }
    }
  }

  // Re-read the target: the caller's snapshot may predate a control change
  // (player caretaker appointed, CEO flipped, nationalization, deletion).
  // Auto-accept must never absorb a corp that is no longer genuinely AI-run,
  // and the valuation must reflect current economics, not a stale read.
  const freshTarget = await corporationsCollection(db).findOne({ _id: target._id });
  if (!freshTarget) return { ok: false, error: "Target corporation no longer exists", status: 404 };
  if (freshTarget.countryOwnerId || freshTarget.ownershipState === "stateOwned")
    return { ok: false, error: "State-owned corporations cannot be acquired", status: 400 };

  // A corporation another corporation controls is that parent's to sell. An
  // AI-run one has no human who could accept, and auto-resolving an offer for
  // it would hand a player's subsidiary to a rival at the asking price with no
  // consent from anyone.
  if (isNppAutoResolvableTarget(freshTarget) && getControllingCorporateParent(freshTarget)) {
    return {
      ok: false,
      error:
        "That corporation is controlled by another corporation, which decides whether it is sold.",
      status: 400,
    };
  }
  if (outcome === "subsidiary") {
    const eligibility = await checkSubsidiaryAcquisition(db, acquirer, freshTarget);
    if (!eligibility.ok) return { ok: false, error: eligibility.error, status: eligibility.status };
  }

  for (const corporation of [acquirer, freshTarget]) {
    const restriction = await controllerTransferBarrierError(
      db,
      corporation,
      currentTurn,
      new Date()
    );
    if (restriction) return { ok: false, error: restriction, status: 403 };
  }
  const valuation = await referenceValuation(db, freshTarget);
  const valuationAnchor = Math.round(valuation.valuationAnchor);
  if (!isNppAutoResolvableTarget(freshTarget)) {
    const dealError = playerTargetDealError(freshTarget, valuation, priceAnchor, currentTurn);
    if (dealError) return { ok: false, error: dealError, status: 400 };
  }
  const now = new Date();
  const offers = acquisitionOffersCollection<AcquisitionOffer>(db);

  // Human-run target (including caretaker-run player corps): unchanged flow.
  // The offer stays pending until the target's CEO accepts, and the target's
  // controlling user is notified. A target that flipped out of AI-run control
  // after search lands here too, so no player property is ever auto-absorbed
  // without consent.
  if (!isNppAutoResolvableTarget(freshTarget)) {
    const res = await offers.insertOne({
      acquirerCorporationId: acquirer._id,
      targetCorporationId: freshTarget._id,
      proposedByCharacterId: proposerCharacterId,
      ...(proposerUserId ? { proposedByUserId: proposerUserId } : {}),
      ...outcomeField,
      priceAnchor: Math.round(priceAnchor),
      targetValuationAnchor: valuationAnchor,
      status: "pending",
      createdAtTurn: currentTurn,
      expiresAtTurn: currentTurn + ACQUISITION_OFFER_DURATION_TURNS,
      createdAt: now,
      updatedAt: now,
    } as AcquisitionOffer);

    // Notify the target's CEO (if a player controls it).
    if (freshTarget.userId) {
      void createNotification({
        userId: freshTarget.userId,
        type: "corp_vote_opened",
        title: "Acquisition offer received",
        message:
          outcome === "subsidiary"
            ? `${acquirer.name} has offered to acquire ${freshTarget.name} and keep it as a subsidiary. Review it in the Deals tab.`
            : `${acquirer.name} has offered to acquire ${freshTarget.name}. Review it in the Deals tab.`,
        metadata: {
          acquisitionOfferId: res.insertedId.toHexString(),
          corporationId: freshTarget._id.toHexString(),
        },
      });
    }

    return {
      ok: true,
      offerId: res.insertedId,
      targetValuationAnchor: valuationAnchor,
      autoAccepted: false,
    };
  }

  // AI-run target: no human can accept, so resolve deterministically
  // against the asking price (reference valuation plus the NPP premium).
  const askingPrice = nppAcquisitionMinimumPrice(valuationAnchor);
  if (!meetsNppAcquisitionThreshold(priceAnchor, valuationAnchor)) {
    await offers.insertOne({
      acquirerCorporationId: acquirer._id,
      targetCorporationId: target._id,
      proposedByCharacterId: proposerCharacterId,
      ...(proposerUserId ? { proposedByUserId: proposerUserId } : {}),
      ...outcomeField,
      priceAnchor: Math.round(priceAnchor),
      targetValuationAnchor: valuationAnchor,
      status: "rejected",
      createdAtTurn: currentTurn,
      expiresAtTurn: currentTurn + ACQUISITION_OFFER_DURATION_TURNS,
      resolvedAtTurn: currentTurn,
      createdAt: now,
      updatedAt: now,
    } as AcquisitionOffer);
    return {
      ok: false,
      error:
        `This AI-run corporation only accepts offers at or above its asking price of ` +
        `₳${askingPrice.toLocaleString("en-US")} (fair value ₳${valuationAnchor.toLocaleString("en-US")} plus a 10 percent premium).`,
      status: 400,
    };
  }

  const offer: AcquisitionOffer = {
    _id: new ObjectId(),
    acquirerCorporationId: acquirer._id,
    targetCorporationId: target._id,
    proposedByCharacterId: proposerCharacterId,
    ...(proposerUserId ? { proposedByUserId: proposerUserId } : {}),
    ...outcomeField,
    priceAnchor: Math.round(priceAnchor),
    targetValuationAnchor: valuationAnchor,
    status: "accepted",
    createdAtTurn: currentTurn,
    expiresAtTurn: currentTurn + ACQUISITION_OFFER_DURATION_TURNS,
    resolvedAtTurn: currentTurn,
    createdAt: now,
    updatedAt: now,
  };
  await offers.insertOne(offer);

  // No human to notify on the target side; the route response carries the outcome.
  let result;
  try {
    result = await executeAgreedAcquisition({ db, offer, currentTurn });
  } catch (err) {
    // Executor threw after refunding the acquirer; nothing dangling stays
    // pending since no human could ever resolve it.
    await offers.updateOne(
      { _id: offer._id, status: "accepted" },
      { $set: { status: "rejected", updatedAt: new Date() } }
    );
    throw err;
  }
  if (!result.ok) {
    await offers.updateOne(
      { _id: offer._id, status: "accepted" },
      { $set: { status: "rejected", updatedAt: new Date() } }
    );
    return result;
  }

  // The target is gone — withdraw every other pending offer that referenced it.
  await offers.updateMany(
    {
      _id: { $ne: offer._id },
      status: "pending",
      $or: [
        { targetCorporationId: offer.targetCorporationId },
        { acquirerCorporationId: offer.targetCorporationId },
      ],
    },
    { $set: { status: "withdrawn", updatedAt: now } }
  );

  return {
    ok: true,
    offerId: offer._id,
    targetValuationAnchor: valuationAnchor,
    autoAccepted: true,
    sectorsMoved: result.sectorsMoved,
    priceAnchor: result.priceAnchor,
    acquirerName: result.acquirerName,
    targetName: result.targetName,
    ...(result.outcome ? { outcome: result.outcome } : {}),
  };
}

export async function acceptAcquisitionOffer(
  db: Db,
  input: { offer: AcquisitionOffer; currentTurn: number }
): Promise<
  Result<{
    sectorsMoved: number;
    priceAnchor: number;
    acquirerName: string;
    targetName: string;
    outcome?: AcquisitionOutcome;
  }>
> {
  const { offer, currentTurn } = input;
  const offers = acquisitionOffersCollection<AcquisitionOffer>(db);

  if (offer.status !== "pending")
    return { ok: false, error: "This offer is no longer open", status: 409 };
  if (currentTurn > offer.expiresAtTurn) {
    await resolveAcquisitionOfferStatus(db, offer, "expired", currentTurn);
    return { ok: false, error: "This offer has expired", status: 400 };
  }

  // The target's cash can grow while the offer waits (a float, an injection),
  // so the price floor is checked again against the company as it is now.
  const target = await corporationsCollection(db).findOne({ _id: offer.targetCorporationId });
  if (target && !isNppAutoResolvableTarget(target)) {
    const dealError = playerTargetDealError(
      target,
      await referenceValuation(db, target),
      offer.priceAnchor,
      currentTurn
    );
    if (dealError) return { ok: false, error: dealError, status: 400 };
  }

  // Atomic claim: only the winner of the pending→accepted transition executes.
  const now = new Date();
  const claim = await offers.updateOne(
    { _id: offer._id, status: "pending" },
    { $set: { status: "accepted", resolvedAtTurn: currentTurn, updatedAt: now } }
  );
  if (claim.matchedCount === 0)
    return { ok: false, error: "This offer is no longer open", status: 409 };

  let result;
  try {
    result = await executeAgreedAcquisition({ db, offer, currentTurn });
  } catch (err) {
    // Executor threw mid-flight. Execution is resumable from the settlement
    // record, so release the claim and let the retry finish it.
    await offers.updateOne(
      { _id: offer._id, status: "accepted" },
      { $set: { status: "pending", updatedAt: new Date() }, $unset: { resolvedAtTurn: "" } }
    );
    throw err;
  }
  if (!result.ok && result.terminal) {
    // Terminal compensation already ran inside the executor: the offer must
    // NOT return to pending (a retry would re-debit and re-pay). It is closed.
    await offers.updateOne(
      { _id: offer._id, status: "accepted" },
      { $set: { status: "failed", updatedAt: new Date() } }
    );
    return { ok: false, error: result.error, status: result.status };
  }
  if (!result.ok) {
    const reopenSet: Record<string, unknown> = { status: "pending", updatedAt: new Date() };
    if (result.referredDecideByTurn != null) {
      // Extend the offer past the review window so it cannot expire while awaiting clearance.
      reopenSet.expiresAtTurn = Math.max(
        offer.expiresAtTurn,
        result.referredDecideByTurn + ACQUISITION_OFFER_DURATION_TURNS
      );
    }
    await offers.updateOne(
      { _id: offer._id, status: "accepted" },
      { $set: reopenSet, $unset: { resolvedAtTurn: "" } }
    );
    return result;
  }

  // The target is gone — withdraw every other pending offer that referenced it.
  await offers.updateMany(
    {
      _id: { $ne: offer._id },
      status: "pending",
      $or: [
        { targetCorporationId: offer.targetCorporationId },
        { acquirerCorporationId: offer.targetCorporationId },
      ],
    },
    { $set: { status: "withdrawn", updatedAt: now } }
  );

  return result;
}

/** An accepted offer untouched this long has lost its executor; a live run finishes in seconds. */
export const STRANDED_ACCEPTED_OFFER_MS = 15 * 60 * 1000;
const STRANDED_OFFER_BATCH = 20;

/**
 * Finishes offers a dead process left at "accepted". The executor resumes from
 * the pinned settlement record, so a rerun never pays a leg twice. An offer
 * whose settlement is already applied is done and is skipped. Runs ahead of
 * player deal actions, outside the turn.
 */
export async function resumeStrandedAcceptedOffers(
  db: Db,
  currentTurn: number,
  now: Date = new Date()
): Promise<{ resumed: number; failed: number }> {
  const offers = acquisitionOffersCollection<AcquisitionOffer>(db);
  const cutoff = new Date(now.getTime() - STRANDED_ACCEPTED_OFFER_MS);
  const candidates = await offers
    .find({
      status: "accepted",
      updatedAt: { $lt: cutoff },
      resolvedAtTurn: { $gte: currentTurn - ACQUISITION_OFFER_DURATION_TURNS },
    })
    .limit(STRANDED_OFFER_BATCH)
    .toArray();
  if (candidates.length === 0) return { resumed: 0, failed: 0 };

  const applied = new Set(
    (
      await acquisitionSettlementsCollection(db)
        .find({ _id: { $in: candidates.map((o) => o._id) }, status: "applied" })
        .project({ _id: 1 })
        .toArray()
    ).map((s) => s._id.toString())
  );

  let resumed = 0;
  let failed = 0;
  for (const offer of candidates) {
    if (applied.has(offer._id.toString())) continue;
    // Take the offer by bumping updatedAt so two workers do not resume it at once.
    const claim = await offers.updateOne(
      { _id: offer._id, status: "accepted", updatedAt: offer.updatedAt },
      { $set: { updatedAt: now } }
    );
    if (claim.matchedCount === 0) continue;

    try {
      const result = await executeAgreedAcquisition({ db, offer, currentTurn });
      if (result.ok) {
        await offers.updateMany(
          {
            _id: { $ne: offer._id },
            status: "pending",
            $or: [
              { targetCorporationId: offer.targetCorporationId },
              { acquirerCorporationId: offer.targetCorporationId },
            ],
          },
          { $set: { status: "withdrawn", updatedAt: now } }
        );
        resumed += 1;
      } else if (result.terminal) {
        await offers.updateOne(
          { _id: offer._id, status: "accepted" },
          { $set: { status: "failed", updatedAt: new Date() } }
        );
        failed += 1;
      } else {
        // Refused before any money moved: reopen it for the accepting side.
        const reopenSet: Record<string, unknown> = { status: "pending", updatedAt: new Date() };
        if (result.referredDecideByTurn != null) {
          reopenSet.expiresAtTurn = Math.max(
            offer.expiresAtTurn,
            result.referredDecideByTurn + ACQUISITION_OFFER_DURATION_TURNS
          );
        }
        await offers.updateOne(
          { _id: offer._id, status: "accepted" },
          { $set: reopenSet, $unset: { resolvedAtTurn: "" } }
        );
      }
    } catch (err) {
      // Left accepted: the next sweep retries after the stale window.
      logger.error("acquisitionOffers", "resume of stranded accepted offer failed", err);
    }
  }
  return { resumed, failed };
}

export async function resolveAcquisitionOfferStatus(
  db: Db,
  offer: AcquisitionOffer,
  status: Extract<AcquisitionOfferStatus, "rejected" | "withdrawn" | "expired">,
  currentTurn: number
): Promise<Result> {
  return withAtomicResult(db, (db) =>
    resolveAcquisitionOfferStatusInTransaction(db, offer, status, currentTurn)
  );
}

async function resolveAcquisitionOfferStatusInTransaction(
  db: Db,
  offer: AcquisitionOffer,
  status: Extract<AcquisitionOfferStatus, "rejected" | "withdrawn" | "expired">,
  currentTurn: number
): Promise<Result> {
  if (offer.status !== "pending")
    return { ok: false, error: "This offer is no longer open", status: 409 };
  const claim = await acquisitionOffersCollection<AcquisitionOffer>(db).updateOne(
    { _id: offer._id, status: "pending" },
    { $set: { status, resolvedAtTurn: currentTurn, updatedAt: new Date() } }
  );
  if (claim.matchedCount === 0)
    return { ok: false, error: "This offer is no longer open", status: 409 };
  // A settlement may hold acquirer money while the offer sits pending (a
  // failed attempt reset the claim for a resumable retry). Withdrawing or
  // rejecting past it would strand the debit with no executor left to run, so
  // compensate first: refund exactly the undelivered remainder, close the
  // record, and release the target claim. Idempotent via the leg stamps.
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

export interface DealSummary {
  offerId: string;
  acquirerCorporationId: string;
  acquirerName: string;
  targetCorporationId: string;
  targetName: string;
  priceAnchor: number;
  targetValuationAnchor: number;
  status: AcquisitionOfferStatus;
  expiresAtTurn: number;
  outcome: AcquisitionOutcome;
}

/** Pending incoming (offers to buy THIS corp) + outgoing (offers THIS corp made). */
export async function listDealsForCorp(
  db: Db,
  corpId: ObjectId
): Promise<{ incoming: DealSummary[]; outgoing: DealSummary[] }> {
  const offers = await acquisitionOffersCollection<AcquisitionOffer>(db)
    .find({
      status: "pending",
      $or: [{ targetCorporationId: corpId }, { acquirerCorporationId: corpId }],
    })
    .sort({ createdAt: -1 })
    .toArray();
  if (offers.length === 0) return { incoming: [], outgoing: [] };

  // Expire stale offers lazily: the accept route refuses them but nothing else
  // ever stamps "expired", so without this they read as pending forever.
  const gameState = await (
    await getGameStateCollection(db)
  ).findOne({ _id: "current" }, { projection: { currentTurn: 1 } });
  const currentTurn = gameState?.currentTurn ?? 0;
  const staleIds = offers.filter((o) => o.expiresAtTurn < currentTurn).map((o) => o._id);
  if (staleIds.length > 0) {
    for (const offer of offers.filter((candidate) => candidate.expiresAtTurn < currentTurn)) {
      await resolveAcquisitionOfferStatus(db, offer, "expired", currentTurn);
    }
    const live = offers.filter((o) => !staleIds.includes(o._id));
    if (live.length === 0) return { incoming: [], outgoing: [] };
    return listDealsFromOffers(live, db, corpId);
  }

  return listDealsFromOffers(offers, db, corpId);
}

async function listDealsFromOffers(
  offers: AcquisitionOffer[],
  db: Db,
  corpId: ObjectId
): Promise<{ incoming: DealSummary[]; outgoing: DealSummary[] }> {
  const corpIds = new Set<string>();
  for (const o of offers) {
    corpIds.add(o.acquirerCorporationId.toString());
    corpIds.add(o.targetCorporationId.toString());
  }
  const corps = (await corporationsCollection(db)
    .find({ _id: { $in: [...corpIds].map((id) => new ObjectId(id)) } })
    .project({ name: 1 })
    .toArray()) as Array<{ _id: ObjectId; name: string }>;
  const nameById = new Map(corps.map((c) => [c._id.toString(), c.name]));
  const nameOf = (id: ObjectId) => nameById.get(id.toString()) ?? "(unknown)";

  const toSummary = (o: AcquisitionOffer): DealSummary => ({
    offerId: o._id.toString(),
    acquirerCorporationId: o.acquirerCorporationId.toString(),
    acquirerName: nameOf(o.acquirerCorporationId),
    targetCorporationId: o.targetCorporationId.toString(),
    targetName: nameOf(o.targetCorporationId),
    priceAnchor: o.priceAnchor,
    targetValuationAnchor: o.targetValuationAnchor,
    status: o.status,
    expiresAtTurn: o.expiresAtTurn,
    outcome: acquisitionOutcomeOf(o),
  });

  const idStr = corpId.toString();
  return {
    incoming: offers.filter((o) => o.targetCorporationId.toString() === idStr).map(toSummary),
    outgoing: offers.filter((o) => o.acquirerCorporationId.toString() === idStr).map(toSummary),
  };
}
