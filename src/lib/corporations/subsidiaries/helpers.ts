import type { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";

/**
 * True iff this corp is a *managed* subsidiary right now: some corporation still
 * controls >50% of its voting power AND the relationship has been formalized.
 * The relationship itself is always derived — `subsidiaryFormalizedAtTurn` is
 * only an opt-in marker, never a stored parent pointer.
 */
export function isFormalizedSubsidiary(
  corp: Pick<Corporation, "subsidiaryFormalizedAtTurn">,
  controllingParent: { corporationId: ObjectId } | null
): boolean {
  return controllingParent != null && corp.subsidiaryFormalizedAtTurn != null;
}

/**
 * The parent-set dividend floor (percent) that is currently ACTIVE for a corp:
 * the stored `parentDividendFloorPct` clamped to `maxRate`, but only while the
 * corp that set it still controls >50% voting power.
 * Otherwise 0 (ignored). Shared by the turn dividend site and the detail mirror.
 */
export function activeParentDividendFloorPct(params: {
  parentDividendFloorPct?: number;
  parentDividendFloorSetByCorpId?: ObjectId;
  controllingParent: { corporationId: ObjectId } | null;
  maxRate: number;
}): number {
  const { parentDividendFloorPct, parentDividendFloorSetByCorpId, controllingParent, maxRate } =
    params;
  if (parentDividendFloorPct == null || parentDividendFloorSetByCorpId == null) return 0;
  if (!controllingParent) return 0;
  if (!controllingParent.corporationId.equals(parentDividendFloorSetByCorpId)) return 0;
  return Math.max(0, Math.min(maxRate, parentDividendFloorPct));
}

/**
 * A corp may act as a subsidiary PARENT only if it is not a national/state-owned
 * corp and is not itself a formalized subsidiary (no chaining). The formalization
 * marker is the derived-model proxy for "is itself a managed subsidiary".
 */
export function isEligibleAsSubsidiaryParent(
  corp: Pick<Corporation, "countryOwnerId" | "subsidiaryFormalizedAtTurn">
): boolean {
  if (corp.countryOwnerId) return false;
  if (corp.subsidiaryFormalizedAtTurn != null) return false;
  return true;
}

/** A corp may be held as a subsidiary only if it is not a national/state-owned corp. */
export function isEligibleAsSubsidiary(corp: Pick<Corporation, "countryOwnerId">): boolean {
  return !corp.countryOwnerId;
}

/**
 * Would making `parent` control `target` create an ownership cycle?
 *
 * Control edges are derived live: for every corp `c`, `getControllingCorporateParent(c)`
 * yields the corp that controls it (>50% voting). Adding a `parent → target` edge
 * introduces a cycle iff `target` already controls `parent` transitively (i.e.
 * `parent` is reachable descending from `target` through existing control edges),
 * or `parent === target`.
 */
export function wouldCreateOwnershipCycle(
  parent: Pick<Corporation, "_id">,
  target: Pick<Corporation, "_id">,
  allCorps: Corporation[]
): boolean {
  if (parent._id.equals(target._id)) return true;

  // childrenByParent: controllerId → corps it currently controls (>50% voting).
  const childrenByParent = new Map<string, ObjectId[]>();
  for (const corp of allCorps) {
    const controller = getControllingCorporateParent(corp);
    if (!controller) continue;
    const key = controller.corporationId.toString();
    const list = childrenByParent.get(key) ?? [];
    list.push(corp._id);
    childrenByParent.set(key, list);
  }

  // Descend from `target`: if we can reach `parent`, target already controls it.
  const parentKey = parent._id.toString();
  const seen = new Set<string>();
  const stack = [target._id.toString()];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    const children = childrenByParent.get(current);
    if (!children) continue;
    for (const childId of children) {
      const childKey = childId.toString();
      if (childKey === parentKey) return true;
      stack.push(childKey);
    }
  }
  return false;
}

/**
 * One-person rule: a subsidiary must be operated by a different human than the
 * parent's owner, the parent's sitting CEO, or the sitting human CEO of any
 * sibling subsidiary of the same parent. An NPP caretaker does not occupy the
 * seat; reclaim is the gate that keeps a stashed human from restoring a second
 * one. Keys on the human, not on `corp.userId` of an NPP-run subsidiary.
 */
export type SubsidiaryCeoBlockReason = "parent" | "sibling";

export interface CrossCountrySecondaryCeoParams {
  /** Character sitting as the subsidiary's human CEO, when there is one. */
  candidateCharacterId?: ObjectId | string | null;
  /** Character sitting as the parent's human CEO, when there is one. */
  parentCeoCharacterId?: ObjectId | string | null;
  parentCountryId?: string | null;
  targetCountryId?: string | null;
}

export interface SubsidiaryCeoBlockParams extends CrossCountrySecondaryCeoParams {
  candidateUserId: ObjectId;
  parentOwnerUserId: ObjectId;
  parentCeoUserId: ObjectId;
  siblingSubsidiaryCeoUserIds: ObjectId[];
}

/**
 * The studio-approved exception to the one-person rule (tickets 2085 and 2088):
 * the parent CEO's account may also run a subsidiary headquartered in another
 * country, through a DIFFERENT character sitting as the subsidiary's CEO. One
 * profile still cannot run both, and a same-country subsidiary is still
 * blocked.
 */
export function crossCountrySecondaryCeoAllowed(params: CrossCountrySecondaryCeoParams): boolean {
  const { candidateCharacterId, parentCeoCharacterId, parentCountryId, targetCountryId } = params;
  if (!candidateCharacterId || !parentCeoCharacterId) return false;
  if (String(candidateCharacterId) === String(parentCeoCharacterId)) return false;
  const parentCountry = (parentCountryId ?? "").trim().toUpperCase();
  const targetCountry = (targetCountryId ?? "").trim().toUpperCase();
  return parentCountry.length > 0 && targetCountry.length > 0 && parentCountry !== targetCountry;
}

export function subsidiaryCeoBlockReason(
  params: SubsidiaryCeoBlockParams
): SubsidiaryCeoBlockReason | null {
  const { candidateUserId, parentOwnerUserId, parentCeoUserId, siblingSubsidiaryCeoUserIds } =
    params;
  const sameAsParentAccount =
    candidateUserId.equals(parentOwnerUserId) || candidateUserId.equals(parentCeoUserId);
  if (sameAsParentAccount && !crossCountrySecondaryCeoAllowed(params)) return "parent";
  if (siblingSubsidiaryCeoUserIds.some((uid) => candidateUserId.equals(uid))) return "sibling";
  return null;
}

export function humanBlockedFromSubsidiaryCeo(params: SubsidiaryCeoBlockParams): boolean {
  return subsidiaryCeoBlockReason(params) != null;
}

export function subsidiaryCeoBlockMessage(reason: SubsidiaryCeoBlockReason): string {
  return reason === "sibling"
    ? "This player already operates another subsidiary of the same parent."
    : "A subsidiary must be run by a different player than the parent.";
}

/**
 * Formalized-subsidiary count per controlling parent corp id (hex). Derived the
 * same way as everywhere else: >50% voting control plus the formalization marker.
 */
export function formalizedSubsidiaryCountByParentId(
  corporations: readonly Corporation[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const corp of corporations) {
    if (corp.subsidiaryFormalizedAtTurn == null) continue;
    const parent = getControllingCorporateParent(corp);
    if (!parent) continue;
    const key = parent.corporationId.toString();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
