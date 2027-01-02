/**
 * Merger-review gate: whether a deal needs clearance, whether it has it, and
 * opening the referral if needed. Runs at the moment two corporations merge,
 * not at share-purchase time, because the engine still measures the firms
 * separately until absorption. A CLEARED review is durable for the
 * (acquirer, target) pair, so a referred hostile takeover can simply be
 * retried after sign-off.
 */

import { mechanicalLawId } from "@/lib/mechanicalLaws/registry";
import { getMechanicalLawLevel, getMechanicalLawLevels } from "@/lib/mechanicalLaws/levels";
import { effectiveForeignInvestmentRule } from "@/lib/mechanicalLaws/rules";
import { controllingRoot } from "@/lib/mechanicalLaws/guards";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { lawLever } from "@/lib/resetLegislation/rules/lawLevers";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { MergerReview, MergerReviewTrigger } from "@/lib/db/types/mergerReview";
import { getGameState } from "@/lib/gameState";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { getEnactedLevel } from "@/lib/politicalLegislation/enactedLevels";
import { carriedLawIdFor } from "@/lib/politicalLegislation/carriedLaw";
import type { LawCountryId } from "@/lib/politicalLegislation/types";
import type { CountryId } from "@/lib/constants/countries";
import { loadCommandEconomyBlockedCountries } from "@/lib/economy/queries/commandEconomyMarketGate";
import { afterCommit } from "@/lib/db/sessionDb";
import { createNotification } from "@/lib/notifications";
import { computeMergerConcentration } from "./concentration";
import { settleDivestitureIfSatisfied } from "./divestiture";
import { resolveMergerAuthority } from "./authority";
import {
  ANTITRUST_LAW_BY_COUNTRY,
  MERGER_REVIEW_TURNS,
  canRefileBlockedMerger,
  thresholdForLevel,
} from "./constants";
import { mergerReviewsCollection } from "@/lib/db/repositories/mergerReviews";

export const MERGER_REVIEWS = "mergerReviews";

/**
 * A corporation under an OVERDUE divestiture order cannot open new
 * acquisitions. Checked at the propose/initiate step rather than at execution,
 * so the block is visible before anyone commits to a price. Still-current
 * orders do not bar anything — only ignoring the deadline does.
 */
export function acquisitionsBarredByDivestiture(
  acquirer: Pick<Corporation, "pendingDivestiture">,
  currentTurn: number
): string | null {
  const obligation = acquirer.pendingDivestiture;
  if (!obligation || currentTurn <= obligation.dueTurn) return null;
  return `This corporation is under an overdue order to divest its ${obligation.sectorType} business and cannot open new acquisitions until it is met.`;
}

/**
 * Live-checked variant of `acquisitionsBarredByDivestiture`: if the stored
 * order is overdue, remeasure the controlled group's market share first and
 * discharge the order if it is already satisfied instead of blocking the player.
 */
export async function checkAcquisitionsBarredByDivestiture(
  db: Db,
  acquirer: Pick<Corporation, "_id" | "pendingDivestiture">,
  currentTurn: number
): Promise<string | null> {
  const barred = acquisitionsBarredByDivestiture(acquirer, currentTurn);
  if (!barred) return null;
  if (await settleDivestitureIfSatisfied(db, acquirer)) return null;
  return barred;
}

export type MergerClearance =
  /** Review does not apply, or the deal is under the threshold. Proceed. */
  | { ok: true; review?: undefined }
  /** A prior review cleared this pair. Proceed; remedy may be attached. */
  | { ok: true; review: MergerReview }
  /** Referred, pending, or blocked. Do not proceed. */
  | { ok: false; error: string; status: number; review: MergerReview; referred?: true };

/**
 * Whether merger review can apply to this pair at all. Ownership and
 * marketization only — never a country list.
 */
async function reviewApplies(db: Db, acquirer: Corporation, target: Corporation): Promise<boolean> {
  // Both sides must be privately owned. A state-owned corp on either side makes
  // the deal an act of the state, not a transaction the state reviews.
  if (acquirer.countryOwnerId || acquirer.ownershipState === "stateOwned") return false;
  if (target.countryOwnerId || target.ownershipState === "stateOwned") return false;

  // Command economy: the state already owns production there, so consolidating
  // two firms is an administrative reorganisation. The feature is inert, which
  // is the correct outcome rather than a gap.
  const blocked = await loadCommandEconomyBlockedCountries(db, [target.countryId]);
  if (blocked.has(target.countryId)) return false;

  return true;
}

async function loadForeignOwnershipStrictness(db: Db, countryId: CountryId): Promise<number> {
  const col = federalBudgetCollection(db);
  if (typeof col?.findOne !== "function") return 0;
  const doc = await col.findOne(
    { _id: getNationalBudgetId(countryId) },
    { projection: { lawLevers: 1 } }
  );
  return lawLever(doc?.lawLevers, "foreignOwnershipStrictness");
}

/** Foreign Investment Act screening applies: buyer's group is foreign and the effective rule screens or caps. */
async function foreignScreeningApplies(
  db: Db,
  acquirer: Corporation,
  target: Corporation,
  foreignOwnershipStrictness?: number
): Promise<boolean> {
  const targetCountry = target.countryId as CountryId;
  const [levels, strictness] = await Promise.all([
    getMechanicalLawLevels(db, targetCountry),
    foreignOwnershipStrictness !== undefined
      ? Promise.resolve(foreignOwnershipStrictness)
      : loadForeignOwnershipStrictness(db, targetCountry),
  ]);
  const rule = effectiveForeignInvestmentRule(levels.foreignInvestment, strictness).kind;
  if (rule !== "screening" && rule !== "cap") return false;
  const root = await controllingRoot(db, acquirer);
  return root.countryId !== target.countryId;
}

/**
 * Evaluate clearance for a deal, opening a referral if one is warranted.
 *
 * Idempotent per pair: a pending review is returned as a block rather than
 * re-referred, and a cleared review short-circuits the whole concentration
 * computation.
 */
export async function assertMergerClearance(
  db: Db,
  acquirer: Corporation,
  target: Corporation,
  trigger: MergerReviewTrigger,
  currentTurn: number,
  foreignOwnershipStrictness?: number
): Promise<MergerClearance> {
  const reviews = mergerReviewsCollection<MergerReview>(db);

  const existing = await reviews.findOne({
    acquirerCorporationId: acquirer._id,
    targetCorporationId: target._id,
    crossOwnership: { $exists: false },
    status: { $in: ["pending", "blocked", "cleared", "clearedWithRemedy"] },
  });
  let deadlineBlockedReview: MergerReview | null = null;
  if (existing) {
    if (existing.status === "cleared" || existing.status === "clearedWithRemedy") {
      return { ok: true, review: existing };
    }
    if (existing.status === "pending") {
      return {
        ok: false,
        status: 409,
        review: existing,
        error: `This merger is under review by the ${existing.countryId} competition authority. A decision is due by turn ${existing.decideByTurn}.`,
      };
    }
    if (canRefileBlockedMerger(existing)) {
      deadlineBlockedReview = existing;
    } else {
      return {
        ok: false,
        status: 400,
        review: existing,
        error: "This merger was blocked by the competition authority and cannot proceed.",
      };
    }
  }

  if (!(await reviewApplies(db, acquirer, target))) return { ok: true };

  // Foreign Investment Act screening: a takeover by a group headquartered
  // abroad is referred even below the concentration threshold.
  const screening = await foreignScreeningApplies(db, acquirer, target, foreignOwnershipStrictness);

  // The country's own competition law (its law book's, else its Competition
  // Act), read through the mechanical levels so a world seeded before the book
  // keeps its act. Otherwise a statute carried by a country merge (unified
  // Germany holds the GDR's); with neither, review fails open.
  const ownLawId = mechanicalLawId(target.countryId as CountryId, "competition");
  const lawId =
    ownLawId ??
    (await carriedLawIdFor(db, target.countryId, Object.values(ANTITRUST_LAW_BY_COUNTRY)));
  if (!lawId && !screening) return { ok: true };
  const level = !lawId
    ? 0
    : ownLawId != null
      ? await getMechanicalLawLevel(db, target.countryId as CountryId, "competition")
      : await getEnactedLevel(db, target.countryId as LawCountryId, lawId);
  const threshold = thresholdForLevel(level);
  if (threshold == null && !screening) return { ok: true };

  const gameState = await getGameState(db);
  const authority = await resolveMergerAuthority(
    db,
    target.countryId,
    gameState?.currentYear ?? null
  );
  if (!authority) return { ok: true };

  const marketMode = await getMarketSystemModeForDb(db);
  const concentration = await computeMergerConcentration(
    db,
    acquirer,
    target,
    marketAtLeast(marketMode, "plants")
  );
  const concentrationReferral =
    threshold != null &&
    !!concentration.leadSectorType &&
    concentration.combinedSharePercent >= threshold;
  if (!concentrationReferral && !screening) return { ok: true };
  // A screening-only referral auto-clears at its deadline unless the authority
  // blocks it: its "threshold" sits at 100%, above any share the deal can hold.
  const referralThreshold = concentrationReferral ? threshold! : 100;

  const now = new Date();
  const reviewFields = {
    acquirerCorporationId: acquirer._id,
    targetCorporationId: target._id,
    acquirerName: acquirer.name,
    targetName: target.name,
    countryId: target.countryId,
    authoritySeatId: authority.seatId,
    lawLevel: level,
    thresholdPercent: referralThreshold,
    leadSectorType: (concentration.leadSectorType ?? target.type) as MergerReview["leadSectorType"],
    combinedSharePercent: concentration.combinedSharePercent,
    overlaps: concentration.overlaps,
    trigger,
    reason: (concentrationReferral
      ? "concentration"
      : "foreignScreening") as MergerReview["reason"],
    status: "pending" as const,
    openedAtTurn: currentTurn,
    decideByTurn: currentTurn + MERGER_REVIEW_TURNS,
    updatedAt: now,
  };

  let review: MergerReview;
  if (deadlineBlockedReview) {
    const reopen = await reviews.updateOne(
      { _id: deadlineBlockedReview._id, status: "blocked", resolvedBy: "deadline" },
      {
        $set: reviewFields,
        $unset: {
          resolvedAtTurn: "",
          resolvedBy: "",
          decidedByCharacterId: "",
          decisionNote: "",
          remedySectorType: "",
        },
      }
    );
    if (reopen.matchedCount === 0) {
      const latest = await reviews.findOne({ _id: deadlineBlockedReview._id });
      if (latest && (latest.status === "cleared" || latest.status === "clearedWithRemedy")) {
        return { ok: true, review: latest };
      }
      if (latest && latest.status === "pending") {
        return {
          ok: false,
          status: 409,
          review: latest,
          error: `This merger is under review by the ${latest.countryId} competition authority. A decision is due by turn ${latest.decideByTurn}.`,
        };
      }
      return {
        ok: false,
        status: 400,
        review: latest ?? deadlineBlockedReview,
        error: "This merger was blocked by the competition authority and cannot proceed.",
      };
    }
    review = {
      _id: deadlineBlockedReview._id,
      ...reviewFields,
      createdAt: deadlineBlockedReview.createdAt,
    };
  } else {
    review = {
      _id: new ObjectId(),
      ...reviewFields,
      createdAt: now,
    };
    await reviews.insertOne(review);
  }

  const notify = (userId: ObjectId, title: string, message: string) =>
    createNotification({
      userId,
      type: "merger_review_opened",
      title,
      message,
      metadata: {
        mergerReviewId: review._id.toHexString(),
        corporationId: acquirer._id.toHexString(),
      },
    });

  await afterCommit(db, async () => {
    if (authority.holderUserId) {
      await notify(
        authority.holderUserId,
        "Merger referred for review",
        concentrationReferral
          ? `${acquirer.name}'s acquisition of ${target.name} would hold ${concentration.combinedSharePercent}% of the national market. As ${authority.seatName} you have until turn ${review.decideByTurn} to decide.`
          : `${acquirer.name}, a group controlled from abroad, wants to take over ${target.name}. Under the Foreign Investment Act you may block it by turn ${review.decideByTurn}; otherwise it is cleared.`
      );
    }
    for (const userId of [acquirer.userId, target.userId]) {
      if (userId) {
        await notify(
          userId,
          "Merger referred for review",
          `The ${authority.seatName} has referred ${acquirer.name}'s acquisition of ${target.name} for competition review. It cannot complete until cleared.`
        );
      }
    }
  });

  return {
    ok: false,
    status: 409,
    review,
    referred: true,
    error: concentrationReferral
      ? `This merger would hold ${concentration.combinedSharePercent}% of the national market, at or above the ${threshold}% threshold. It has been referred to the ${authority.seatName} and cannot complete until cleared.`
      : `This takeover by a foreign-controlled group needs Foreign Investment Act screening. It has been referred to the ${authority.seatName}, who has until turn ${review.decideByTurn} to block it; otherwise it is cleared.`,
  };
}
