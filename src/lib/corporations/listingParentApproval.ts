import type { Db, ObjectId } from "mongodb";
import type { Corporation, Shareholder } from "@/lib/db/types/corporation";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

/**
 * A controlling corporate parent's approval for a private corporation's late
 * IPO. The parent is the only non-CEO shareholder, so the listing dilutes only
 * the parent's own stake. Approval belongs to the parent CEO who gave it: a
 * change of parent CEO or a new minority holder voids it.
 */
export interface ListingParentApprovalRecord {
  parentCorporationId: ObjectId;
  approvedByUserId: ObjectId;
  approvedByCharacterId?: ObjectId;
  approvedAtTurn: number;
}

export type ListingParentApprovalParent = Pick<
  Corporation,
  "userId" | "ceoId" | "ceoType" | "ceoVacant" | "caretakerCeo"
> & { _id: ObjectId };

/**
 * Holders other than the CEO's own character. Mirrors the late-IPO gate:
 * character and corporation rows count, and the CEO's own character row never
 * does.
 */
export function nonCeoShareholders(
  corporation: Pick<Corporation, "ceoId" | "shareholders">
): Shareholder[] {
  const ceoIdStr = corporation.ceoId?.toString();
  return (corporation.shareholders ?? []).filter(
    (s) =>
      s.shares > 0 &&
      s.characterId?.toString() !== ceoIdStr &&
      // Corporation holders are also "non-CEO."
      (s.corporationId !== undefined || s.characterId !== undefined)
  );
}

/**
 * The controlling corporate parent when its holding is the ONLY non-CEO
 * position. That is the one case where the parent's consent can unblock an
 * IPO: the parent is diluting itself. Any other minority holder (another
 * character or company) still blocks the listing.
 */
export function controllingParentOnlyNonCeoHolder(
  corporation: Corporation
): { parentCorporationId: ObjectId; ownershipPct: number } | null {
  const parent = getControllingCorporateParent(corporation);
  if (!parent) return null;
  const rows = nonCeoShareholders(corporation);
  if (rows.length === 0) return null;
  const onlyParent = rows.every(
    (s) =>
      s.corporationId?.equals(parent.corporationId) &&
      s.characterId === undefined &&
      s.imperialCharacterId === undefined &&
      s.nppId === undefined &&
      s.fundId === undefined
  );
  return onlyParent
    ? { parentCorporationId: parent.corporationId, ownershipPct: parent.ownershipPct }
    : null;
}

/** True when the recorded approval still comes from the parent's current CEO. */
export function listingParentApprovalMatches(
  corporation: Pick<Corporation, "listingParentApproval">,
  parent: ListingParentApprovalParent
): boolean {
  const approval = corporation.listingParentApproval;
  if (!approval) return false;
  if (!approval.parentCorporationId.equals(parent._id)) return false;
  if (parent.ceoVacant === true || !parent.userId) return false;
  if (!parent.userId.equals(approval.approvedByUserId)) return false;
  return isCeoActor(parent, {
    userId: parent.userId.toString(),
    activeCharacterId: approval.approvedByCharacterId?.toString() ?? null,
  });
}

/**
 * Resolve a currently valid parent listing approval. Null when the parent's
 * stake is no longer the only non-CEO position, the parent's CEO changed, or no
 * approval is recorded.
 */
export async function resolveValidListingParentApproval(
  db: Db,
  corporation: Corporation
): Promise<{ parentCorporationId: ObjectId; approvedAtTurn: number } | null> {
  if (!corporation.listingParentApproval) return null;
  const onlyParent = controllingParentOnlyNonCeoHolder(corporation);
  if (!onlyParent) return null;
  const parent = await corporationsCollection(db).findOne(
    { _id: onlyParent.parentCorporationId },
    {
      projection: {
        _id: 1,
        userId: 1,
        ceoId: 1,
        ceoType: 1,
        ceoVacant: 1,
        caretakerCeo: 1,
      },
    }
  );
  if (
    !parent ||
    !listingParentApprovalMatches(corporation, parent as ListingParentApprovalParent)
  ) {
    return null;
  }
  return {
    parentCorporationId: onlyParent.parentCorporationId,
    approvedAtTurn: corporation.listingParentApproval.approvedAtTurn,
  };
}
