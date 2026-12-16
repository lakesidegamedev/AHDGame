import type { Db, ObjectId } from "mongodb";
import { isCeoActor, type CeoActor } from "@/lib/corporations/ceoActor";
import type { Corporation } from "@/lib/db/types/corporation";
import { resolveControllingCorporateParent } from "@/lib/corporations/reservedCorporateHoldings";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

/**
 * True iff `callerUserId` is the sitting CEO (owner) of the corporation that
 * currently controls `sub` (>50% voting power), AND `sub` is formalized as a
 * managed subsidiary.
 *
 * Parent authority is DERIVED here on every call: the controlling parent is
 * recomputed from `sub.shareholders` plus unsold shares still reserved in
 * open corp-placed sell orders/listings, so listing a controlling block for
 * sale does not silently drop parent powers before the trade fills. `userId`
 * is never used to carry parent authority.
 */
async function checkParentChain(
  db: Db,
  caller: ObjectId | CeoActor,
  current: Corporation,
  visited: Set<string>,
  depth: number
): Promise<boolean> {
  if (depth >= 8) return false;
  const controllingParent = await resolveControllingCorporateParent(db, current);
  if (!controllingParent) return false;
  const parentIdStr = controllingParent.corporationId.toString();
  if (visited.has(parentIdStr)) return false;
  visited.add(parentIdStr);

  const parent = await corporationsCollection(db).findOne(
    { _id: controllingParent.corporationId },
    {
      projection: {
        userId: 1,
        ceoId: 1,
        ceoType: 1,
        caretakerCeo: 1,
        ceoVacant: 1,
        countryOwnerId: 1,
        subsidiaryFormalizedAtTurn: 1,
        shareholders: 1,
        totalShares: 1,
        superShareMultiplier: 1,
      },
    }
  );
  if (!parent) return false;
  const callerRunsParent =
    parent.ceoVacant !== true &&
    parent.userId != null &&
    ("userId" in caller && typeof caller.userId === "string"
      ? isCeoActor(parent, caller)
      : parent.userId.equals(caller as ObjectId));
  if (callerRunsParent) return true;
  if (parent.subsidiaryFormalizedAtTurn == null || parent.countryOwnerId) return false;
  return checkParentChain(db, caller, parent, visited, depth + 1);
}

export async function canActOnCorporationAsParent(
  db: Db,
  caller: ObjectId | CeoActor,
  sub: Corporation
): Promise<boolean> {
  if (sub.subsidiaryFormalizedAtTurn == null) return false;
  if (sub.countryOwnerId) return false;
  return checkParentChain(db, caller, sub, new Set<string>([sub._id.toString()]), 0);
}

/** True when no player sits in the corporation's CEO chair, so an AI manager runs it. */
export function isAiRunCorporation(sub: Pick<Corporation, "ceoType" | "ceoVacant">): boolean {
  return sub.ceoVacant === true || sub.ceoType === "npp";
}

/**
 * True iff `callerUserId` may steer an AI-run subsidiary's operations (sector
 * retooling, logo) as the controlling parent's CEO. Same control rule as
 * `canActOnCorporationAsParent`; a subsidiary with a sitting player CEO keeps
 * those decisions with its own CEO.
 */
export async function canDirectSubsidiaryAsParent(
  db: Db,
  caller: ObjectId | CeoActor,
  sub: Corporation
): Promise<boolean> {
  if (!isAiRunCorporation(sub)) return false;
  return canActOnCorporationAsParent(db, caller, sub);
}

/**
 * The controlling parent corporation's id when `callerUserId` may direct `sub`
 * as its parent CEO, else null. Used to stamp who directed a change.
 */
export async function directingParentCorporationId(
  db: Db,
  caller: ObjectId | CeoActor,
  sub: Corporation
): Promise<ObjectId | null> {
  if (!(await canDirectSubsidiaryAsParent(db, caller, sub))) return null;
  return (await resolveControllingCorporateParent(db, sub))?.corporationId ?? null;
}
