/**
 * The management overhead (positive margin points) a corporation pays this
 * turn. The single read point for the margin stack and anything that wraps it
 * (for example a CEO-level discount). State-owned corporations are exempt.
 */
import type { Corporation } from "@/lib/db/types";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { ceoOverheadDiscountPp } from "@/lib/corporations/rules/nppCeoCareer";
import { ceoAlignmentEffects } from "@/lib/corporations/rules/subsidiaryGovernance";
import type { CorporationLookups } from "./types";

export function managementOverheadPpForCorp(
  corp: Pick<Corporation, "_id" | "countryOwnerId" | "ownershipState"> &
    Partial<Pick<Corporation, "ceoType" | "ceoPay" | "operatorPolicy">>,
  lookups: Pick<CorporationLookups, "managementOverheadPpByCorpId" | "soeSizeCostByCorpId">
): number {
  // State-owned corporations pay on their country's holdings once the SOE
  // size cost is on; otherwise they are exempt.
  if (isStateOwned(corp))
    return lookups.soeSizeCostByCorpId?.get(corp._id.toString())?.overheadPp ?? 0;
  const pp = lookups.managementOverheadPpByCorpId?.get(corp._id.toString()) ?? 0;
  if (corp.ceoType !== "npp") return pp;
  // A levelled NPP CEO trims overhead (capped at 2pp), while sustained
  // parent-CEO friction (alignment < 40) adds real administrative overhead.
  const level = corp.ceoPay?.level;
  const discounted = level != null ? pp - ceoOverheadDiscountPp(level, pp) : pp;
  const friction =
    corp.ceoPay?.alignment != null
      ? ceoAlignmentEffects(corp.ceoPay.alignment, corp.operatorPolicy?.compensationTier)
          .frictionOverheadPp
      : 0;
  return discounted + friction;
}
