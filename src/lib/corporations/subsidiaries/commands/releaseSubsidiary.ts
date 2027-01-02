import type { Db, ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { dismissCaretakerCeo } from "@/lib/corporations/caretakerCeo";
import { canActOnCorporationAsParent } from "../authorization";
import { SUBSIDIARY_MIN_AGE_TURNS } from "../constants";
import { fail, type SubsidiaryCommandResult } from "../commandTypes";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { reconcileGroupDivestitureForCorporation } from "@/lib/corporations/mergerReview/divestiture";

export interface ReleaseSubsidiaryInput {
  sub: Corporation;
  callerUserId: ObjectId;
  /** The character the caller is playing as; a sibling character is not the parent CEO. */
  callerCharacterId?: string | null;
  dismissCaretaker?: boolean;
  turn: number;
  now: Date;
}

/**
 * Parent stops managing the subsidiary (without necessarily selling shares).
 * Clears the formalization marker and dividend-floor fields; optionally dismisses
 * an NPP caretaker the parent installed (restoring the underlying human).
 */
export async function releaseSubsidiary(
  db: Db,
  input: ReleaseSubsidiaryInput
): Promise<SubsidiaryCommandResult<{ caretakerDismissed: boolean }>> {
  const { sub, callerUserId, dismissCaretaker, turn, now } = input;

  if (
    !(await canActOnCorporationAsParent(
      db,
      { userId: callerUserId.toString(), activeCharacterId: input.callerCharacterId },
      sub
    ))
  ) {
    return fail("You are not authorized to manage this subsidiary.", 403);
  }

  if (sub.subsidiaryFormalizedAtTurn == null) {
    return fail("This corporation is not a formalized subsidiary.");
  }
  if (turn - sub.subsidiaryFormalizedAtTurn < SUBSIDIARY_MIN_AGE_TURNS) {
    const remaining = SUBSIDIARY_MIN_AGE_TURNS - (turn - sub.subsidiaryFormalizedAtTurn);
    return fail(`A subsidiary cannot be released for another ${remaining} turn(s).`);
  }

  await corporationsCollection(db).updateOne(
    { _id: sub._id },
    {
      $unset: {
        subsidiaryFormalizedAtTurn: "",
        parentDividendFloorPct: "",
        parentDividendFloorSetByCorpId: "",
        parentAutoFund: "",
        groupDirection: "",
        groupReceiving: "",
      },
      $set: { updatedAt: now },
    }
  );

  // Clear the relationship first so restoring the stashed human is not judged
  // as reclaiming a second subsidiary seat in the same group.
  let caretakerDismissed = false;
  if (dismissCaretaker && sub.caretakerCeo) {
    const released = { ...sub, subsidiaryFormalizedAtTurn: undefined };
    const dismiss = await dismissCaretakerCeo(db, { corp: released, turn, now });
    caretakerDismissed = dismiss.ok;
  }

  await reconcileGroupDivestitureForCorporation(db, sub._id).catch(() => undefined);
  return { ok: true, caretakerDismissed };
}
