/**
 * Merger-review lifecycle: the authority's decision, the deadline fallback, and
 * the divestiture remedy from order to discharge.
 *
 * The deadline fallback is deterministic and published (see `autoResolveDecision`
 * and the bands in `constants.ts`). A player can read off the card what happens
 * if the seat stays silent, which is the difference between a review and a coin
 * flip.
 */

import { logger } from "@/lib/observability/logger";
import { ObjectId, type Db } from "mongodb";
import type { AcquisitionOffer } from "@/lib/db/types/acquisitionOffer";
import type { MergerReview, PendingDivestiture } from "@/lib/db/types/mergerReview";
import type { CountryId } from "@/lib/constants/countries";
import { createNotification } from "@/lib/notifications";
import { recordAudit } from "@/lib/audit/recordAudit";
import {
  collectFundedCorporationPayment,
  creditTreasuryProceedsFromAnchor,
} from "@/lib/nationalization/treasury";
import { atomicallyDebitCorpLiquidCapital } from "@/lib/financialTxLog/atomicCashGuard";
import { emitTx } from "@/lib/financialTxLog/emit";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  getCorpFxRate,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  controlChildrenFromCorporations,
  controlledGroupIds,
  loadControlChildren,
  settleDivestitureIfSatisfied,
  type MergerReviewLookups,
} from "./divestiture";
import { loadIndustryBasis } from "../corpMarketShare";
import type { CorporationType } from "@/lib/constants/corporations";
import {
  autoResolveDecision,
  canDecideMergerReview,
  MERGER_REMEDY_TURNS,
  overdueDivestitureFineRate,
  type MergerReviewDecision,
} from "./constants";
import { acquisitionOffersCollection } from "@/lib/db/repositories/acquisitionOffers";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { mergerReviewsCollection } from "@/lib/db/repositories/mergerReviews";
import { resolveAcquisitionOfferStatus } from "../commands/acquisitions/resolveAcquisitionOfferStatus";

export type LifecycleResult<T = object> =
  { ok: false; error: string; status: number } | ({ ok: true } & T);

async function notifyParties(
  db: Db,
  review: MergerReview,
  title: string,
  message: string
): Promise<void> {
  const corps = await corporationsCollection(db)
    .find({ _id: { $in: [review.acquirerCorporationId, review.targetCorporationId] } })
    .project<{ _id: ObjectId; userId?: ObjectId }>({ userId: 1 })
    .toArray();
  for (const corp of corps) {
    if (!corp.userId) continue;
    void createNotification({
      userId: corp.userId,
      type: "merger_review_decided",
      title,
      message,
      metadata: {
        mergerReviewId: review._id.toHexString(),
        corporationId: review.acquirerCorporationId.toHexString(),
      },
    });
  }
}

/**
 * Hand down a decision. `decidedByCharacterId` is the seated officeholder when a
 * player decided; omit it for the deadline path, which stamps `resolvedBy:
 * "deadline"` instead.
 */
export async function decideMergerReview(
  db: Db,
  input: {
    review: MergerReview;
    decision: MergerReviewDecision;
    currentTurn: number;
    decidedByCharacterId?: ObjectId;
    decisionNote?: string;
  }
): Promise<LifecycleResult<{ review: MergerReview }>> {
  const { review, decision, currentTurn, decidedByCharacterId, decisionNote } = input;
  const byAuthority = Boolean(decidedByCharacterId);
  if (review.crossOwnership && (!byAuthority || decision === "clearedWithRemedy")) {
    return {
      ok: false,
      error: "A share-stake referral requires a player ruling to clear or block it.",
      status: 400,
    };
  }
  if (!canDecideMergerReview(review.status, decision, byAuthority)) {
    const error =
      review.status === "blocked" && decision === "blocked"
        ? "This review is already blocked"
        : "This review has already been decided";
    return { ok: false, error, status: 409 };
  }

  const overturnedFromBlocked = review.status === "blocked";
  const now = new Date();
  const set: Partial<MergerReview> = {
    status: decision,
    resolvedAtTurn: currentTurn,
    resolvedBy: byAuthority ? "authority" : "deadline",
    updatedAt: now,
  };
  if (decidedByCharacterId) set.decidedByCharacterId = decidedByCharacterId;
  if (decisionNote) set.decisionNote = decisionNote;
  // The remedy is always the industry that tripped the threshold. Letting the
  // authority pick a different one would let a friendly officeholder order the
  // divestiture of something harmless and call the problem solved.
  if (decision === "clearedWithRemedy") set.remedySectorType = review.leadSectorType;

  const unset: Partial<Record<keyof MergerReview, "">> = {};
  if (decision !== "clearedWithRemedy" && review.remedySectorType) unset.remedySectorType = "";
  if (overturnedFromBlocked && !decisionNote && review.decisionNote) unset.decisionNote = "";

  // Atomic claim on the current status transition so concurrent decisions or
  // the deadline sweep cannot race and both resolve the same review.
  const claim = await mergerReviewsCollection<MergerReview>(db).updateOne(
    {
      _id: review._id,
      status: review.status,
      ...(review.crossOwnership ? { updatedAt: review.updatedAt } : {}),
    },
    Object.keys(unset).length > 0 ? { $set: set, $unset: unset } : { $set: set }
  );
  if (claim.matchedCount === 0)
    return { ok: false, error: "This review has already been decided", status: 409 };

  if (decision === "blocked" && !review.crossOwnership) {
    // Route open offers through resolveAcquisitionOfferStatus so any offer
    // holding an in-progress settlement compensates cleanly before closing.
    const pendingOffers = await acquisitionOffersCollection<AcquisitionOffer>(db)
      .find({
        acquirerCorporationId: review.acquirerCorporationId,
        targetCorporationId: review.targetCorporationId,
        status: "pending",
      })
      .toArray();
    for (const offer of pendingOffers) {
      await resolveAcquisitionOfferStatus(db, offer, "rejected", currentTurn);
    }
  }

  const decided = { ...review, ...set } as MergerReview;
  if (unset.remedySectorType === "") delete decided.remedySectorType;
  if (unset.decisionNote === "") delete decided.decisionNote;

  const headline =
    decision === "blocked"
      ? byAuthority
        ? "Merger blocked"
        : "Merger blocked at deadline"
      : decision === "clearedWithRemedy"
        ? "Merger cleared with conditions"
        : "Merger cleared";
  const body =
    decision === "blocked"
      ? byAuthority
        ? `${review.acquirerName}'s acquisition of ${review.targetName} was blocked on competition grounds.`
        : `${review.acquirerName}'s acquisition of ${review.targetName} was blocked automatically at the review deadline. The reviewing authority can still clear it, or you can resubmit for a new review.`
      : decision === "clearedWithRemedy"
        ? `${review.acquirerName}'s acquisition of ${review.targetName} may proceed, on condition that the combined firm divests its ${review.leadSectorType} business within ${MERGER_REMEDY_TURNS} turns of completion.`
        : `${review.acquirerName}'s acquisition of ${review.targetName} was cleared.`;
  if (review.crossOwnership) {
    const action = decision === "cleared" ? "cleared" : "blocked";
    await notifyParties(
      db,
      decided,
      `Share stake ${action}`,
      `The Attorney General ${action} ${review.acquirerName}'s request to hold up to ${review.crossOwnership.maxShares.toLocaleString("en-US")} shares in ${review.targetName}. No trade was placed.`
    );
  } else {
    await notifyParties(db, decided, headline, body);
  }

  recordAudit({
    source: byAuthority ? "api" : "turn",
    action: "merger.review.decide",
    category: "corp",
    turn: currentTurn,
    ts: now,
    subject: { type: "corporation", id: review.acquirerCorporationId, name: review.acquirerName },
    refs: { corporationId: review.acquirerCorporationId },
    outcome: "ok",
    meta: {
      mergerReviewId: review._id,
      decision,
      resolvedBy: set.resolvedBy,
      ...(overturnedFromBlocked ? { overturnedFrom: "blocked" } : {}),
      combinedSharePercent: review.combinedSharePercent,
      thresholdPercent: review.thresholdPercent,
      countryId: review.countryId,
    },
  });

  return { ok: true, review: decided };
}

/**
 * Turn phase: resolve every review whose deadline has passed, on the published
 * bands. Idempotent — a review the authority already decided is no longer
 * pending and is skipped.
 */
export async function resolveDueMergerReviews(
  db: Db,
  currentTurn: number
): Promise<{ resolved: number }> {
  const due = await mergerReviewsCollection<MergerReview>(db)
    .find({
      status: "pending",
      decideByTurn: { $lte: currentTurn },
      crossOwnership: { $exists: false },
    })
    .toArray();
  let resolved = 0;
  for (const review of due) {
    try {
      const decision = autoResolveDecision(review.combinedSharePercent, review.thresholdPercent);
      const result = await decideMergerReview(db, { review, decision, currentTurn });
      if (result.ok) resolved += 1;
    } catch (err) {
      logger.error(
        "mergerReview",
        `failed to auto-resolve due review ${review._id.toString()} on turn ${currentTurn}`,
        err
      );
    }
  }
  return { resolved };
}

/**
 * Attach the divestiture obligation to the acquirer once a remedied deal has
 * actually completed. Called by the executors AFTER the merge commits — an
 * obligation attached at decision time would bind a deal that never happened.
 */
export async function attachMergerRemedy(
  db: Db,
  review: MergerReview,
  acquirerId: ObjectId,
  currentTurn: number
): Promise<void> {
  if (review.status !== "clearedWithRemedy" || !review.remedySectorType) return;
  const obligation: PendingDivestiture = {
    reviewId: review._id,
    sectorType: review.remedySectorType,
    dueTurn: currentTurn + MERGER_REMEDY_TURNS,
    thresholdPercent: review.thresholdPercent,
    countryId: review.countryId,
  };
  await corporationsCollection(db).updateOne(
    { _id: acquirerId },
    { $set: { pendingDivestiture: obligation, updatedAt: new Date() } }
  );
}

/**
 * Turn phase: reconcile every standing divestiture order, clearing compliant
 * groups (before OR after their deadline) and fining only groups that remain
 * non-compliant past `dueTurn`.
 *
 * The fine is a fraction of the ₳ revenue the corp still earns in the industry
 * it was ordered to leave, so ignoring the order costs more the more valuable
 * the thing being kept is. Paid to the reviewing country's treasury. An overdue
 * corp is also barred from opening new acquisitions (enforced at the propose
 * and takeover gates).
 */
export async function fineOverdueDivestitures(
  db: Db,
  currentTurn: number,
  lookups?: MergerReviewLookups
): Promise<{ fined: number; cleared: number; totalAnchor: number }> {
  const corps = await corporationsCollection(db)
    .find(
      { pendingDivestiture: { $exists: true } },
      {
        projection: {
          pendingDivestiture: 1,
          name: 1,
          countryId: 1,
          liquidCurrencyCode: 1,
          userId: 1,
        },
      }
    )
    .toArray();
  if (corps.length === 0) return { fined: 0, cleared: 0, totalAnchor: 0 };

  const now = new Date();
  // Fines and discharges change neither voting control nor industry revenue.
  // Read after subsidiary cleanup and keep the snapshot local to this sweep.
  const industries = new Map<CountryId, Set<CorporationType>>();
  for (const { pendingDivestiture: order } of corps) {
    if (!order) continue;
    const country = order.countryId as CountryId;
    let types = industries.get(country);
    if (!types) industries.set(country, (types = new Set()));
    types.add(order.sectorType);
  }
  const [children, nationalMarkets] = await Promise.all([
    lookups?.corporations
      ? Promise.resolve(controlChildrenFromCorporations(lookups.corporations))
      : loadControlChildren(db),
    Promise.all(
      [...industries].map(
        async ([country, types]) =>
          [
            country,
            lookups
              ? await loadIndustryBasis(db, country, [...types], false, lookups)
              : await loadIndustryBasis(db, country, [...types]),
          ] as const
      )
    ),
  ]);
  const markets = new Map(nationalMarkets);
  const rates = new Map<CurrencyCode | undefined, number>();
  let fined = 0;
  let cleared = 0;
  let totalAnchor = 0;
  for (const corp of corps) {
    const obligation = corp.pendingDivestiture;
    if (!obligation) continue;
    try {
      const basis = markets.get(obligation.countryId as CountryId)?.get(obligation.sectorType);
      const group = await controlledGroupIds(db, corp._id, children);
      if (await settleDivestitureIfSatisfied(db, corp, { basis, group })) {
        cleared += 1;
        continue;
      }
      // Orders that are not yet overdue are reconciled above so compliance
      // clears immediately, but no fine is levied until after `dueTurn`.
      if (obligation.dueTurn >= currentTurn) continue;
      if (!basis) continue;

      let groupRevenueAnchor = 0;
      for (const [corpId, anchor] of basis.anchorByCorp) {
        if (group.has(corpId)) groupRevenueAnchor += anchor;
      }
      if (groupRevenueAnchor <= 0) continue;

      const currency = resolveCorpLiquidCurrencyCode(corp);
      let fxRate = rates.get(currency);
      if (fxRate === undefined) {
        const lookupRate = currency ? lookups?.exchangeRatesByCurrency?.get(currency) : undefined;
        fxRate =
          lookups?.exchangeRatesByCurrency && lookupRate !== undefined && lookupRate > 0
            ? fxRateForCorpFromMap(corp, lookups.exchangeRatesByCurrency)
            : await getCorpFxRate(db, corp);
        rates.set(currency, fxRate);
      }
      const turnsOverdue = Math.max(0, currentTurn - obligation.dueTurn);
      const fineRate = overdueDivestitureFineRate(turnsOverdue);
      const fineLocal = Math.round(
        anchorToCorpLiquidCapital(groupRevenueAnchor * fineRate, corp, fxRate)
      );
      if (fineLocal <= 0) continue;

      const fundedPaid = await collectFundedCorporationPayment(db, {
        countryId: obligation.countryId as CountryId,
        corpId: corp._id,
        corpCurrency: currency ?? "USD",
        amountLocal: fineLocal,
        key: `merger-overdue-fine:${corp._id.toString()}:${obligation.reviewId.toString()}:${obligation.sectorType}:${currentTurn}`,
        now,
        flow: "regulatory_fine",
        site: "mergerReview:fineOverdueDivestitures",
      });
      if (fundedPaid === 0) continue;
      if (fundedPaid === null) {
        const debit = await atomicallyDebitCorpLiquidCapital(db, corp._id, fineLocal, {
          corporateObligation: true,
        });
        if (!debit.ok) continue; // Cannot pay this turn; the order stands and it is retried next turn.
      }

      // The fine was DEBITED in the corporation's currency, but the reviewing
      // country's treasury keeps its books in its OWN currency. Credit the ₳
      // amount converted for the receiving country, not the payer's local figure
      // — otherwise a cross-border acquirer over- or under-pays the government by
      // the exchange-rate difference.
      if (fundedPaid === null) {
        await creditTreasuryProceedsFromAnchor(
          db,
          obligation.countryId as CountryId,
          corpLiquidCapitalToAnchor(fineLocal, corp, fxRate),
          now,
          { flow: "regulatory_fine" }
        );
      }
      await emitTx(db, {
        type: "corp_fine",
        turn: currentTurn,
        createdAt: now,
        subjectType: "corporation",
        subjectId: corp._id,
        subjectName: corp.name,
        amount: -fineLocal,
        currencyCode: currency ?? "USD",
        counterpartyType: "government",
        counterpartyName: obligation.countryId,
        meta: {
          kind: "merger_divestiture_overdue",
          mergerReviewId: obligation.reviewId.toString(),
          sectorType: obligation.sectorType,
        },
      });
      fined += 1;
      totalAnchor += corpLiquidCapitalToAnchor(fineLocal, corp, fxRate);

      if (corp.userId) {
        void createNotification({
          userId: corp.userId,
          type: "merger_remedy_overdue",
          title: "Divestiture overdue",
          message: `${corp.name} has not divested its ${obligation.sectorType} business as ordered (${turnsOverdue} turns overdue). A fine of ${fineLocal.toLocaleString()} (${Math.round(fineRate * 100)}% of sector revenue) was levied and it cannot open new acquisitions until the order is met.`,
          metadata: {
            corporationId: corp._id.toHexString(),
            mergerReviewId: obligation.reviewId.toHexString(),
          },
        });
      }
    } catch (err) {
      logger.error(
        "mergerReview",
        `failed to process overdue divestiture for corp ${corp._id.toString()} on turn ${currentTurn}`,
        err
      );
    }
  }
  return { fined, cleared, totalAnchor: Math.round(totalAnchor) };
}
