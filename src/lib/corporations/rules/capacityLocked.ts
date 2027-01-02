import type { CorporateSector } from "@/lib/db/types/corporationSector";

/**
 * A holding the single-sector capacity command would refuse: listed for sale,
 * mid property transition, or holding a pending construction loan. Mirrors
 * buildCapacity's capacityMutationFilter so bulk never bypasses a guard.
 */
export function capacityLocked(
  s: Pick<CorporateSector, "forSale" | "constructionPropertyTransition" | "constructionFinancing">
): boolean {
  return (
    s.forSale != null ||
    s.constructionPropertyTransition != null ||
    s.constructionFinancing?.status === "awaiting_approval" ||
    s.constructionFinancing?.status === "funding"
  );
}
