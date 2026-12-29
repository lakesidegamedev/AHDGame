import { isMarketStakeReviewEligibleTarget } from "@/lib/countries/us/rules/marketStakeReview";
import { afterCommit } from "@/lib/db/sessionDb";
import { createNotification } from "@/lib/notifications";
import { createHash } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { MergerReview } from "@/lib/db/types/mergerReview";
import type { HorizontalReviewBasis } from "@/lib/mechanicalLaws/guards";
import { mergerReviewsCollection } from "@/lib/db/repositories/mergerReviews";
import { shareholderVotingPower, totalVotingPower } from "../superShares";
import { loadReservedCorporatePositions } from "../reservedCorporateHoldings";
import { resolveMergerAuthority } from "./authority";
import { getGameStateCore } from "@/lib/gameState";
import { loadCommandEconomyBlockedCountries } from "@/lib/economy/queries/commandEconomyMarketGate";

export function crossOwnershipTermsMatch(
  review: MergerReview,
  basis: HorizontalReviewBasis,
  totalShares: number
): boolean {
  const terms = review.crossOwnership;
  return (
    terms != null &&
    terms.totalShares === totalShares &&
    terms.buyerRoot === basis.buyerRoot &&
    terms.targetRoot === basis.targetRoot &&
    review.leadSectorType === basis.sectorType &&
    review.thresholdPercent === basis.capPercent &&
    review.lawLevel === basis.lawLevel
  );
}

export function crossOwnershipReviewId(buyerId: ObjectId, targetId: ObjectId): ObjectId {
  const pair = `cross-ownership:${buyerId.toHexString()}:${targetId.toHexString()}`;
  return new ObjectId(createHash("sha256").update(pair).digest("hex").slice(0, 24));
}

export interface CrossOwnershipReviewSummary {
  status: MergerReview["status"];
  resolvedBy: MergerReview["resolvedBy"] | null;
  maxShares: number;
  currentShares: number;
  remainingShares: number;
}

/**
 * What the latest ruling means for this buyer today. A review governs a trade
 * only while its terms still match, and a deadline ruling never clears a share
 * stake, so anything else is reported as absent.
 */
export function summarizeCrossOwnershipReview(
  review: MergerReview | null,
  basis: HorizontalReviewBasis,
  totalShares: number,
  currentShares: number
): CrossOwnershipReviewSummary | null {
  if (!review || !crossOwnershipTermsMatch(review, basis, totalShares)) return null;
  if (review.status === "cleared" && review.resolvedBy !== "authority") return null;
  if (review.status === "clearedWithRemedy") return null;
  const maxShares = review.crossOwnership?.maxShares ?? 0;
  return {
    status: review.status,
    resolvedBy: review.resolvedBy ?? null,
    maxShares,
    currentShares,
    remainingShares: review.status === "cleared" ? Math.max(0, maxShares - currentShares) : 0,
  };
}

/** Read-only lookup of the pair's standing review for the buy screen. */
export async function loadCrossOwnershipReviewSummary(
  db: Db,
  input: {
    buyerId: ObjectId;
    target: Pick<Corporation, "_id" | "totalShares" | "shareholders">;
    basis: HorizontalReviewBasis;
  }
): Promise<CrossOwnershipReviewSummary | null> {
  const { buyerId, target, basis } = input;
  const holders = (target.shareholders ?? []).filter((row) => row.corporationId?.equals(buyerId));
  const reserved = (await loadReservedCorporatePositions(db, target._id))
    .filter((row) => row.corporationId.equals(buyerId))
    .reduce((sum, row) => sum + row.shares, 0);
  const currentShares = holders.reduce((sum, row) => sum + row.shares, 0) + reserved;
  const review = await mergerReviewsCollection<MergerReview>(db).findOne({
    _id: crossOwnershipReviewId(buyerId, target._id),
    trigger: "crossOwnership",
  });
  return summarizeCrossOwnershipReview(review, basis, target.totalShares ?? 0, currentShares);
}

/** A filing never executes a trade, and clearance can never confer control. */
export async function reviewMarketStake(
  db: Db,
  input: {
    buyer: Corporation;
    target: Corporation;
    addedShares: number;
    basis: HorizontalReviewBasis;
    file: boolean;
    turn: number;
  }
): Promise<"allow" | "filed" | "pending" | "blocked" | "required" | "unavailable" | "changed"> {
  const { buyer, target, addedShares, basis, file, turn } = input;
  if (!isMarketStakeReviewEligibleTarget(target)) return "unavailable";
  const holders = (target.shareholders ?? []).filter((row) => row.corporationId?.equals(buyer._id));
  const reserved = (await loadReservedCorporatePositions(db, target._id))
    .filter((row) => row.corporationId.equals(buyer._id))
    .reduce((sum, row) => sum + row.shares, 0);
  const maxShares = holders.reduce((sum, row) => sum + row.shares, reserved + addedShares);
  const votes = holders.reduce(
    (sum, row) => sum + shareholderVotingPower(target, row),
    reserved + addedShares
  );
  if (maxShares * 2 >= target.totalShares || votes * 2 >= totalVotingPower(target))
    return "unavailable";
  const id = crossOwnershipReviewId(buyer._id, target._id);
  const reviews = mergerReviewsCollection<MergerReview>(db);
  const prior = await reviews.findOne({ _id: id, trigger: "crossOwnership" });
  if (prior?.crossOwnership && crossOwnershipTermsMatch(prior, basis, target.totalShares)) {
    if (prior.status === "pending") return "pending";
    if (prior.status === "blocked") return "blocked";
    if (
      prior.status === "cleared" &&
      prior.resolvedBy === "authority" &&
      maxShares <= prior.crossOwnership.maxShares
    )
      return "allow";
  }
  if (!file) return "required";
  const game = await getGameStateCore(db);
  const authority = await resolveMergerAuthority(db, "US", game?.currentYear ?? null);
  if (!authority || (await loadCommandEconomyBlockedCountries(db, ["US"])).has("US"))
    return "unavailable";
  const now = new Date();
  const review: MergerReview = {
    _id: id,
    acquirerCorporationId: buyer._id,
    targetCorporationId: target._id,
    acquirerName: buyer.name,
    targetName: target.name,
    countryId: "US",
    authoritySeatId: authority.seatId,
    trigger: "crossOwnership",
    leadSectorType: basis.sectorType,
    combinedSharePercent: basis.buyerMarketShare,
    thresholdPercent: basis.capPercent,
    lawLevel: basis.lawLevel,
    overlaps: [],
    crossOwnership: {
      maxShares,
      totalShares: target.totalShares,
      buyerRoot: basis.buyerRoot,
      targetRoot: basis.targetRoot,
    },
    status: "pending",
    openedAtTurn: turn,
    decideByTurn: Number.MAX_SAFE_INTEGER,
    createdAt: now,
    updatedAt: now,
  };
  if (prior) {
    const result = await reviews.replaceOne(
      { _id: id, trigger: "crossOwnership", status: prior.status, updatedAt: prior.updatedAt },
      review
    );
    if (!result.matchedCount) return "changed";
  } else {
    await reviews.insertOne(review);
  }
  if (authority.holderUserId) {
    const userId = authority.holderUserId;
    await afterCommit(db, async () => {
      await createNotification({
        userId,
        type: "merger_review_opened",
        title: "Share stake referred for review",
        message: `${buyer.name} requested clearance to hold up to ${maxShares.toLocaleString("en-US")} shares in ${target.name}. You can clear or block the stake from your office.`,
        metadata: { mergerReviewId: id.toHexString(), corporationId: buyer._id.toHexString() },
      });
    });
  }
  return "filed";
}
