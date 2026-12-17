/**
 * Who a corporation actually belongs to.
 *
 * An ownerless corporation stores the all-zero `SYSTEM_USER_ID` sentinel in
 * `userId` rather than leaving it null, so a bare `userId != null` test reads an
 * ownerless corp as owned. Owner checks go through `hasHumanOwner` so the
 * sentinel counts as "no owner".
 */
import type { ObjectId } from "mongodb";

/** The all-zero user id the game writes for a corporation with no human owner. */
export const SYSTEM_USER_ID = "000000000000000000000000";

/** True when `userId` names a real human owner: present and not the system sentinel. */
export function hasHumanOwner(userId: ObjectId | string | null | undefined): boolean {
  return userId != null && userId.toString() !== SYSTEM_USER_ID;
}

/**
 * True when a `caretakerCeo` stash records a real human behind the corporation.
 *
 * A stash naming the sentinel user is bogus: nobody holds the corp, so there is
 * no seat to reclaim and it is a plain NPP corp. A stash with no
 * `underlyingUserId` at all predates the field and keeps the old reading (a real
 * owner is behind it).
 */
export function caretakerStashHasOwner(caretakerCeo: unknown): boolean {
  if (caretakerCeo == null) return false;
  const underlyingUserId = (caretakerCeo as { underlyingUserId?: unknown }).underlyingUserId;
  return underlyingUserId == null || String(underlyingUserId) !== SYSTEM_USER_ID;
}
