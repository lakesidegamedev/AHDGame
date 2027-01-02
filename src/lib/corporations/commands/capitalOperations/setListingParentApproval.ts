import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { controllingParentOnlyNonCeoHolder } from "@/lib/corporations/listingParentApproval";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { recordAudit } from "@/lib/audit/recordAudit";

export interface SetListingParentApprovalInput {
  db: Db;
  sub: Corporation;
  callerUserId: ObjectId;
  /** The character the caller is playing as; a sibling character is not the parent CEO. */
  callerCharacterId?: string | null;
  approved: boolean;
  turn: number;
  now: Date;
}

export type SetListingParentApprovalResult =
  { ok: true; approved: boolean } | { ok: false; error: string; status: number };

/**
 * A controlling parent corporation's CEO approves or withdraws approval for
 * the private company's public listing. The listing still dilutes only the
 * parent's own stake: this approval is valid only while the parent is the sole
 * non-CEO shareholder and the same CEO remains in place.
 */
export async function setListingParentApproval(
  input: SetListingParentApprovalInput
): Promise<SetListingParentApprovalResult> {
  const { db, sub, callerUserId, callerCharacterId, approved, turn, now } = input;

  if (!sub.isPrivate) {
    return { ok: false, error: "This corporation is already public.", status: 400 };
  }
  if (sub.countryOwnerId) {
    return {
      ok: false,
      error: "State-owned corporations do not use parent listing approval.",
      status: 400,
    };
  }

  const onlyParent = controllingParentOnlyNonCeoHolder(sub);
  if (!onlyParent) {
    return {
      ok: false,
      error:
        "This corporation has other shareholders besides its controlling parent, so a parent listing approval cannot unblock its IPO.",
      status: 400,
    };
  }

  const parent = await corporationsCollection(db).findOne(
    { _id: onlyParent.parentCorporationId },
    {
      projection: {
        _id: 1,
        name: 1,
        userId: 1,
        ceoId: 1,
        ceoType: 1,
        ceoVacant: 1,
        caretakerCeo: 1,
      },
    }
  );
  if (!parent) {
    return {
      ok: false,
      error: "The controlling parent corporation could not be found.",
      status: 404,
    };
  }

  if (
    !isCeoActor(parent, {
      userId: callerUserId.toString(),
      activeCharacterId: callerCharacterId ?? null,
    })
  ) {
    return {
      ok: false,
      error: `Only the CEO of ${parent.name} can approve or withdraw approval for this listing.`,
      status: 403,
    };
  }

  if (approved) {
    const approverCharacterId =
      callerCharacterId ??
      (parent.ceoType === "character" ? (parent.ceoId?.toString() ?? null) : null);
    await corporationsCollection(db).updateOne(
      { _id: sub._id },
      {
        $set: {
          listingParentApproval: {
            parentCorporationId: onlyParent.parentCorporationId,
            approvedByUserId: callerUserId,
            ...(approverCharacterId
              ? { approvedByCharacterId: new ObjectId(approverCharacterId) }
              : {}),
            approvedAtTurn: turn,
          },
          updatedAt: now,
        },
      }
    );
  } else {
    await corporationsCollection(db).updateOne(
      { _id: sub._id },
      { $unset: { listingParentApproval: "" }, $set: { updatedAt: now } }
    );
  }

  recordAudit({
    source: "api",
    action: "corp.listingParentApproval",
    category: "corp",
    turn,
    subject: { type: "corporation", id: sub._id, name: sub.name },
    refs: { corporationId: sub._id },
    outcome: "ok",
    meta: { approved, parentCorporationId: onlyParent.parentCorporationId.toString() },
  });

  return { ok: true, approved };
}
