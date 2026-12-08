import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { NPP } from "@/lib/db/types/npp";
import { characterCeoResidencyFailure } from "@/lib/corporations/ceoEligibilityRules";
import { resolveControllingCorporateParent } from "@/lib/corporations/reservedCorporateHoldings";
import {
  appointCaretakerCeo,
  caretakerReappointCooldownRemaining,
  corporationLane,
  gatherCaretakerAffiliations,
  installCaretakerForVacantCorp,
  pickCaretakerNpp,
} from "@/lib/corporations/caretakerCeo";
import { nppCeoSelectionLane } from "@/lib/corporations/nppCeoAffiliations";
import { openCeoTenure, closeCeoTenure } from "@/lib/corporations/ceoHistory";
import { canActOnCorporationAsParent } from "../authorization";
import { subsidiaryCeoBlockMessage, subsidiaryCeoBlockReason } from "../helpers";
import { collectSiblingSubsidiaryCeoUserIds, resolveParentCeoUserId } from "../parentContext";
import { fail, type SubsidiaryCommandResult } from "../commandTypes";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";

export interface AppointSubsidiaryCeoInput {
  sub: Corporation;
  callerUserId: ObjectId;
  /** The character the caller is playing as; a sibling character is not the parent CEO. */
  callerCharacterId?: string | null;
  ceoType: "character" | "npp";
  characterId?: ObjectId;
  forcedNppId?: string;
  turn: number;
  now: Date;
}

/**
 * Parent CEO reseats the subsidiary's CEO. NPP path reuses the existing
 * caretaker mechanisms for sitting humans or vacant seats, preserving ownership. Character
 * path enforces the one-person rule and updates `userId`/`ceoId`/`ceoType`.
 */
export async function appointSubsidiaryCeo(
  db: Db,
  input: AppointSubsidiaryCeoInput
): Promise<SubsidiaryCommandResult<{ ceoType: "character" | "npp"; nppName?: string }>> {
  const { sub, callerUserId, ceoType, characterId, forcedNppId, turn, now } = input;

  if (
    !(await canActOnCorporationAsParent(
      db,
      { userId: callerUserId.toString(), activeCharacterId: input.callerCharacterId },
      sub
    ))
  ) {
    return fail("You are not authorized to manage this subsidiary.", 403);
  }

  const controllingParent = await resolveControllingCorporateParent(db, sub);
  if (!controllingParent) return fail("This corporation is no longer a subsidiary.", 409);
  const parent = await corporationsCollection(db).findOne({ _id: controllingParent.corporationId });
  if (!parent) return fail("Parent corporation not found.", 404);

  if (ceoType === "npp") {
    if (sub.ceoVacant && !sub.caretakerCeo) {
      if (caretakerReappointCooldownRemaining(sub, turn) > 0) {
        return fail("This subsidiary must wait until its caretaker reappointment cooldown ends.");
      }
      const sectorLane = forcedNppId
        ? undefined
        : await nppCeoSelectionLane(db, sub.countryId, corporationLane(sub));
      const affiliations = await gatherCaretakerAffiliations(db, sub.countryId, {
        withTrackRecords: sectorLane != null,
      });
      const nppId = pickCaretakerNpp(affiliations, forcedNppId, sectorLane);
      if (!nppId) return fail("No eligible NPP is available to caretake this subsidiary.");
      const npp = await nppsCollection(db).findOne(
        { _id: new ObjectId(nppId) },
        { projection: { name: 1 } }
      );
      if (!npp) return fail("No eligible NPP is available to caretake this subsidiary.");

      await installCaretakerForVacantCorp(db, { corp: sub, nppId, turn, now });
      return { ok: true, ceoType: "npp", nppName: npp.name };
    }
    const appoint = await appointCaretakerCeo(db, { corp: sub, forcedNppId, turn, now });
    if (!appoint.ok) {
      const msg =
        appoint.error === "already-caretaker"
          ? "This subsidiary is already run by an NPP caretaker."
          : appoint.error === "ceo-not-character"
            ? "The subsidiary must currently have a human CEO before an NPP caretaker can be installed."
            : appoint.error === "reclaim-cooldown"
              ? "This subsidiary must wait until its caretaker reappointment cooldown ends."
              : appoint.error === "no-eligible-npp" || appoint.error === "npp-not-eligible"
                ? "No eligible NPP is available to caretake this subsidiary."
                : "Could not install an NPP caretaker.";
      return fail(msg);
    }
    return { ok: true, ceoType: "npp", nppName: appoint.nppName };
  }

  // Character path.
  if (!characterId) return fail("A character is required to appoint a human CEO.");
  const character = await charactersCollection(db).findOne(
    { _id: characterId },
    { projection: { userId: 1, homeState: 1, countryId: 1 } }
  );
  if (!character || !character.userId) {
    return fail("The selected character cannot serve as CEO (no owning player).");
  }
  const residencyFailure = characterCeoResidencyFailure(character, sub);
  if (residencyFailure === "headquarters-state") {
    return fail("The appointed CEO must reside in the subsidiary's headquarters state.", 403);
  }
  if (residencyFailure === "country") {
    return fail("The appointed CEO must reside in the subsidiary's home country.", 403);
  }

  // One-person rule keys on sitting humans, not NPP-caretaker stash.
  const parentOwnerUserId = parent.userId;
  const parentCeoUserId = await resolveParentCeoUserId(db, parent);
  const siblingCeoUserIds = await collectSiblingSubsidiaryCeoUserIds(db, parent._id, sub._id);
  const block = subsidiaryCeoBlockReason({
    candidateUserId: character.userId,
    parentOwnerUserId,
    parentCeoUserId,
    siblingSubsidiaryCeoUserIds: siblingCeoUserIds,
  });
  if (block) return fail(subsidiaryCeoBlockMessage(block), 403);

  // Reseat: close the current holder's tenure, then set the new human CEO.
  const previousCeoId = sub.ceoId;
  await corporationsCollection(db).updateOne(
    { _id: sub._id },
    {
      $set: {
        ceoId: characterId,
        ceoType: "character",
        userId: character.userId,
        ceoVacant: false,
        updatedAt: now,
      },
      $unset: { caretakerCeo: "", pendingCeoCharacterId: "" },
    }
  );
  if (previousCeoId) await closeCeoTenure(db, sub._id, { holderId: previousCeoId, turn });
  await openCeoTenure(db, sub._id, { holderId: characterId, ceoType: "character", turn });

  return { ok: true, ceoType: "character" };
}
