/**
 * Caretaker CEOs: handing your corporation to an NPP to run while you keep
 * ownership. appointCaretakerCeo seats an eligible in-country NPP as operating CEO
 * under the same safe limits as NPP corps; dismissCaretakerCeo restores the owner,
 * with a 3 day cooldown before reappointing (CARETAKER_REAPPOINT_COOLDOWN_TURNS).
 * Vacant corps get a caretaker the same way (installCaretakerForVacantCorp).
 */
/**
 * Caretaker CEO: a player corp owner may hand day-to-day operation of their
 * own corporation to an autonomous NPP caretaker.
 *
 * The corp runs through the existing, fully-clamped NPP corp brain
 * (`processNppCorporationDecisions` -> `ceoArchetype`) exactly like a spawned
 * NPP corp, with the same `SAFE_*` bounds.
 *
 * Unlike a spawned NPP corp, this is player-appointed and player-revoked:
 * `corp.userId` deliberately stays the appointing owner so they keep
 * `requireCeo` authorization and private-data access and can reclaim the seat
 * at any time. The displaced human CEO is stashed in `corp.caretakerCeo` so
 * dismissal restores them exactly.
 *
 * This module is the mechanism only; the feature gate
 * (`nppAutonomyAtLeast(corp.countryId, "v1")`) lives at the call site.
 */

import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { NPP } from "@/lib/db/types/npp";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { openCeoTenure, closeCeoTenure } from "./ceoHistory";
import { hasHumanOwner } from "./ownerIdentity";
import { chooseNppCorpCeo, type NppCorpCeoAffiliation } from "@/lib/admin/nppCorpCeoSelection";
import { type OperatingSectorType } from "@/lib/constants/corporations";
import {
  gatherNppCeoAffiliations,
  nppCeoSelectionLane,
  type GatherNppCeoAffiliationsOptions,
} from "./nppCeoAffiliations";
import { subsidiaryReclaimBlocked } from "@/lib/corporations/subsidiaries/parentContext";
import { characterCeoResidencyFailure } from "@/lib/corporations/ceoEligibilityRules";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";

/** Reason a caretaker appointment was rejected (pure, before any I/O). */
export type CaretakerAppointmentError =
  | "corp-not-found"
  | "already-caretaker"
  | "ceo-vacant"
  | "ceo-not-character"
  | "reclaim-cooldown"
  | "no-eligible-npp"
  | "npp-not-eligible";

/* Cooldown, in turns (= real hours), after an owner reclaims control before a new caretaker may be installed. Prevents flipping between owner and caretaker to game whichever operator is advantageous. */
export const CARETAKER_REAPPOINT_COOLDOWN_TURNS = 3 * TURNS_PER_DAY;

/**
 * Validate (purely) that `corp` is in a state where its human CEO may install a
 * caretaker NPP. Returns the error code, or `null` when the appointment is
 * allowed. Kept side-effect-free so the branching is exhaustively unit-testable.
 * `currentTurn` is needed to enforce the post-reclaim reappointment cooldown.
 */
export function validateCaretakerAppointment(
  corp: Pick<
    Corporation,
    "ceoType" | "ceoVacant" | "caretakerCeo" | "ceoId" | "caretakerCooldownUntilTurn"
  > | null,
  currentTurn: number
): CaretakerAppointmentError | null {
  if (!corp) return "corp-not-found";
  if (corp.caretakerCeo) return "already-caretaker";
  if (corp.ceoVacant) return "ceo-vacant";
  // Only a sitting human CEO can hand operation to a caretaker. An imperial or
  // existing NPP CEO is not the player-owner case this feature serves.
  if (corp.ceoType && corp.ceoType !== "character") return "ceo-not-character";
  // Post-reclaim cooldown: a recently-reclaimed corp must wait before handing off again.
  if (corp.caretakerCooldownUntilTurn != null && currentTurn < corp.caretakerCooldownUntilTurn) {
    return "reclaim-cooldown";
  }
  return null;
}

/**
 * Turns remaining on the post-reclaim caretaker cooldown, or 0 if none. Surfaced
 * to the corp detail so the UI can disable the "hand to caretaker" affordance and
 * explain why. Pure.
 */
export function caretakerReappointCooldownRemaining(
  corp: Pick<Corporation, "caretakerCooldownUntilTurn">,
  currentTurn: number
): number {
  if (corp.caretakerCooldownUntilTurn == null) return 0;
  return Math.max(0, corp.caretakerCooldownUntilTurn - currentTurn);
}

/**
 * Choose which NPP should caretake `corp`. If `forcedNppId` is supplied it must
 * be a free (non-CEO) NPP in the corp's country; otherwise the balanced
 * `chooseNppCorpCeo` picker selects one from the country pool. Returns the NPP
 * id string, or `null` when no eligible NPP exists. `sectorLane` (v6 only)
 * makes the picker prefer a good CEO record in that lane; a forced (player-
 * chosen) NPP is never overridden.
 */
export function pickCaretakerNpp(
  affiliations: NppCorpCeoAffiliation[],
  forcedNppId?: string,
  sectorLane?: OperatingSectorType
): string | null {
  if (forcedNppId) {
    const isFree = affiliations.some((a) => a.freeNpps.some((n) => n.id === forcedNppId));
    return isFree ? forcedNppId : null;
  }
  const choice = chooseNppCorpCeo({ affiliations, ...(sectorLane ? { sectorLane } : {}) });
  // A caretaker reuses an EXISTING free NPP only — we never spin up a brand-new
  // NPP just to run a player's corp (that is the spawn path's job).
  return choice.kind === "existing" ? choice.nppId : null;
}

/** The operating lane a corporation runs under, from its primary type. */
export function corporationLane(corp: Pick<Corporation, "type">): OperatingSectorType | undefined {
  return corp.type ? corp.type : undefined;
}

export interface AppointCaretakerCeoResult {
  ok: boolean;
  error?: CaretakerAppointmentError;
  nppId?: string;
  nppName?: string;
}

/**
 * Install an NPP caretaker as operator of `corp`. Owner (`userId`) and
 * shareholders are untouched; only operation moves to the NPP.
 *  - close the outgoing human CEO's tenure, open an `npp` tenure;
 *  - set `ceoType:"npp"` + `ceoId`, stash displaced human in `caretakerCeo`,
 *    zero `ceoSalary` (absent human draws no pay; NPP salaries accrue to NPP
 *    funds, not the player's configured salary).
 */
export async function appointCaretakerCeo(
  db: Db,
  args: { corp: Corporation; forcedNppId?: string; turn: number; now: Date }
): Promise<AppointCaretakerCeoResult> {
  const { corp, forcedNppId, turn, now } = args;

  const invalid = validateCaretakerAppointment(corp, turn);
  if (invalid) return { ok: false, error: invalid };

  // NPP engine 6: an unforced pick prefers a good record in the corp's lane.
  const sectorLane = forcedNppId
    ? undefined
    : await nppCeoSelectionLane(db, corp.countryId, corporationLane(corp));
  const affiliations = await gatherCaretakerAffiliations(db, corp.countryId, {
    withTrackRecords: sectorLane != null,
  });
  const nppId = pickCaretakerNpp(affiliations, forcedNppId, sectorLane);
  if (!nppId) return { ok: false, error: forcedNppId ? "npp-not-eligible" : "no-eligible-npp" };

  const nppOid = new ObjectId(nppId);
  const npp = await nppsCollection(db).findOne({ _id: nppOid }, { projection: { name: 1 } });
  if (!npp) return { ok: false, error: "npp-not-eligible" };

  await corporationsCollection(db).updateOne(
    { _id: corp._id },
    {
      $set: {
        ceoId: nppOid,
        ceoType: "npp",
        ceoVacant: false,
        ceoSalary: 0,
        caretakerCeo: {
          underlyingCharacterId: corp.ceoId,
          underlyingUserId: corp.userId,
          appointedTurn: turn,
          appointmentSource: "owner",
          mandate: "active",
        },
        updatedAt: now,
      },
      // A caretaker replaces autopilot; it must not silently resume on reclaim.
      $unset: { pendingCeoCharacterId: "", autopilot: "" },
    }
  );

  // Tenure log: close the human's open tenure, open the NPP's.
  await closeCeoTenure(db, corp._id, { holderId: corp.ceoId, turn });
  await openCeoTenure(db, corp._id, { holderId: nppOid, ceoType: "npp", turn });

  return { ok: true, nppId, nppName: npp.name };
}

export interface DismissCaretakerCeoResult {
  ok: boolean;
  error?: "not-caretaker" | "one-person-rule";
  restoredCharacterId?: string;
}

/**
 * Dismiss the caretaker NPP and restore the human owner as CEO. Idempotent-safe:
 * a corp without `caretakerCeo` is a no-op error. `ceoSalary` is NOT restored —
 * the returning owner re-sets their own pay.
 */
export async function dismissCaretakerCeo(
  db: Db,
  args: { corp: Corporation; turn: number; now: Date }
): Promise<DismissCaretakerCeoResult> {
  const { corp, turn, now } = args;
  if (!corp.caretakerCeo) return { ok: false, error: "not-caretaker" };

  const { underlyingCharacterId, underlyingUserId, appointmentSource } = corp.caretakerCeo;
  const underlyingCharacter = underlyingCharacterId
    ? await charactersCollection(db).findOne(
        { _id: underlyingCharacterId },
        { projection: { homeState: 1, countryId: 1 } }
      )
    : null;
  const eligibleUnderlyingCharacter =
    underlyingCharacter &&
    characterCeoResidencyFailure(underlyingCharacter, corp, {
      countryWide: isStateOwned(corp),
    }) === null
      ? underlyingCharacter
      : null;
  if (eligibleUnderlyingCharacter) {
    const blocked = await subsidiaryReclaimBlocked(db, corp, underlyingUserId);
    if (blocked) return { ok: false, error: "one-person-rule" };
  }
  // Only an owner-initiated handoff can be cycled for an advantage. An NPP that
  // filled a resignation vacancy must be immediately recoverable and must not
  // leave a blanket reappointment ban behind. Missing provenance predates this
  // field, so it is treated as the safer vacancy recovery case.
  const reappointmentCooldown =
    appointmentSource === "owner"
      ? { caretakerCooldownUntilTurn: turn + CARETAKER_REAPPOINT_COOLDOWN_TURNS }
      : {};

  if (!eligibleUnderlyingCharacter) {
    // No human remains eligible at this headquarters, so release the NPP but
    // leave a plain vacant seat rather than restoring an out-of-location CEO.
    await corporationsCollection(db).updateOne(
      { _id: corp._id },
      {
        $set: {
          ceoType: "character",
          userId: underlyingUserId,
          ceoVacant: true,
          ceoVacantSinceTurn: turn,
          ...reappointmentCooldown,
          updatedAt: now,
        },
        $unset: {
          caretakerCeo: "",
          ceoId: "",
          ...(appointmentSource === "owner" ? {} : { caretakerCooldownUntilTurn: "" }),
        },
      }
    );
    // Close the caretaker NPP's tenure; there is no eligible human tenure to reopen.
    if (corp.ceoId) await closeCeoTenure(db, corp._id, { holderId: corp.ceoId, turn });
    return { ok: true };
  }

  await corporationsCollection(db).updateOne(
    { _id: corp._id },
    {
      $set: {
        ceoId: eligibleUnderlyingCharacter._id,
        ceoType: "character",
        userId: underlyingUserId,
        ceoVacant: false,
        ...reappointmentCooldown,
        updatedAt: now,
      },
      $unset: {
        caretakerCeo: "",
        ...(appointmentSource === "owner" ? {} : { caretakerCooldownUntilTurn: "" }),
      },
    }
  );

  // Close the caretaker NPP's tenure, reopen the restored human's.
  if (corp.ceoId) await closeCeoTenure(db, corp._id, { holderId: corp.ceoId, turn });
  await openCeoTenure(db, corp._id, {
    holderId: eligibleUnderlyingCharacter._id,
    ceoType: "character",
    turn,
  });

  return { ok: true, restoredCharacterId: eligibleUnderlyingCharacter._id.toString() };
}

/**
 * Pure builder for the corporations write that installs an NPP caretaker onto a
 * corp whose human CEO has ALREADY departed (a hard-departure vacancy). Unlike
 * `appointCaretakerCeo` (player-initiated on a still-seated CEO), this is used
 * by the turn-loop auto-installer.
 *
 * The `caretakerCeo` stash — which is what gives the owner the dismiss/reclaim
 * affordance — is written only when an owning `userId` survived the departure
 * (e.g. resignation, retirement). When the departure also cleared ownership
 * (relocation, residency loss), the corp becomes a plain NPP-operated corp with
 * no stash. An ownerless corp stores the sentinel `SYSTEM_USER_ID` rather than a
 * null `userId`, so the guard goes through `hasHumanOwner`. `underlyingCharacterId`
 * is stashed only when a character id survived.
 */
export function buildVacantCaretakerCeoUpdate(
  corp: Pick<Corporation, "ceoId" | "userId">,
  nppOid: ObjectId,
  turn: number,
  now: Date
): { set: Record<string, unknown>; unset: Record<string, ""> } {
  const set: Record<string, unknown> = {
    ceoId: nppOid,
    ceoType: "npp",
    ceoVacant: false,
    ceoSalary: 0,
    updatedAt: now,
  };
  const unset: Record<string, ""> = { pendingCeoCharacterId: "", ceoVacantSinceTurn: "" };
  // An ownerless corp carries the all-zero SYSTEM_USER_ID sentinel, not a null
  // userId, so a null test would stash a caretaker nobody can reclaim.
  if (hasHumanOwner(corp.userId)) {
    set.caretakerCeo = {
      ...(corp.ceoId != null ? { underlyingCharacterId: corp.ceoId } : {}),
      underlyingUserId: corp.userId,
      appointedTurn: turn,
      appointmentSource: "vacancy",
      mandate: "active",
    };
  }
  return { set, unset };
}

/**
 * Install an NPP caretaker onto a single already-vacant corp (turn-loop path).
 * Caller is responsible for the autonomy gate and for choosing `nppId` from a
 * free-NPP pool. Writes the corp update + opens the NPP tenure (closing any
 * lingering human tenure).
 */
export async function installCaretakerForVacantCorp(
  db: Db,
  args: { corp: Corporation; nppId: string; turn: number; now: Date }
): Promise<void> {
  const { corp, nppId, turn, now } = args;
  const nppOid = new ObjectId(nppId);
  const { set, unset } = buildVacantCaretakerCeoUpdate(corp, nppOid, turn, now);
  await corporationsCollection(db).updateOne({ _id: corp._id }, { $set: set, $unset: unset });
  if (corp.ceoId != null) await closeCeoTenure(db, corp._id, { holderId: corp.ceoId, turn });
  await openCeoTenure(db, corp._id, { holderId: nppOid, ceoType: "npp", turn });
}

/**
 * Re-seat a caretaker on a corp that still carries the owner's `caretakerCeo`
 * stash but was marked vacant. The stash and mandate stay as they are; only the
 * operating seat is filled again, so the corp stops shedding sectors.
 */
export async function reseatStrandedCaretaker(
  db: Db,
  args: { corp: Corporation; nppId: string; turn: number; now: Date }
): Promise<void> {
  const { corp, nppId, turn, now } = args;
  const nppOid = new ObjectId(nppId);
  await corporationsCollection(db).updateOne(
    { _id: corp._id },
    {
      $set: { ceoId: nppOid, ceoType: "npp", ceoVacant: false, ceoSalary: 0, updatedAt: now },
      $unset: { ceoVacantSinceTurn: "", pendingCeoCharacterId: "" },
    }
  );
  if (corp.ceoId != null) await closeCeoTenure(db, corp._id, { holderId: corp.ceoId, turn });
  await openCeoTenure(db, corp._id, { holderId: nppOid, ceoType: "npp", turn });
}

/**
 * Gather the per-affiliation free-NPP view for `countryId` that the picker
 * needs. Delegates to the shared gatherer; kept as a named export because the
 * turn-loop installer and its tests address it here.
 */
export async function gatherCaretakerAffiliations(
  db: Db,
  countryId: Corporation["countryId"],
  options: GatherNppCeoAffiliationsOptions = {}
): Promise<NppCorpCeoAffiliation[]> {
  return gatherNppCeoAffiliations(db, countryId, options);
}
