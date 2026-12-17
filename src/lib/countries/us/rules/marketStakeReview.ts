import type { Corporation } from "@/lib/db/types/corporation";

export function isMarketStakeReviewEligibleTarget(
  target: Pick<Corporation, "countryId" | "countryOwnerId">
): boolean {
  return target.countryId === "US" && !target.countryOwnerId;
}
