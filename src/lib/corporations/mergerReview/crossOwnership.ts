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
import { getGameState } from "@/lib/gameState";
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
  const pair = `cross-ownership:${buyer._id.toHexString()}:${target._id.toHexString()}`;
  const id = new ObjectId(createHash("sha256").update(pair).digest("hex").slice(0, 24));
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
  const game = await getGameState(db);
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
