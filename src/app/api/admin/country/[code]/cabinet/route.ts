import { withAdminRoute } from "@/lib/api/withAdminAuth";
/**
 * POST /api/admin/country/[code]/cabinet — admin cabinet seat management.
 * Actions: appoint (direct seat, bypasses PM appointment / Senate
 * confirmation), remove (no cooldown), resetCooldown (clears the per-seat
 * appointment cooldown so the seat can be reappointed early). Works for every country: the
 * parliamentary family (incl. one-party states) syncs both cabinet
 * collections; presidential countries use the unified one only.
 * Auth: requireAdmin
 * Errors: 400, 403, 404, 409
 */
import { NextResponse } from "next/server";
import { initialMinisterialActionFields } from "@/lib/cabinet/ministerialActionPool";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { parseJsonBody } from "@/lib/api/validate";
import { badRequest, forbidden, notFound, errorResponse } from "@/lib/api/errors";
import {
  COUNTRY_CONFIGS,
  type CountryId,
  isParliamentarySystemForGovernmentType,
} from "@/lib/constants/countries";
import { getCabinetPositions } from "@/lib/constants/cabinetMechanics";
import { isSeatActive } from "@/lib/cabinet/rosterEra";
import { getLiveGameYear } from "@/lib/cabinet/liveGameYear";
import { getCabinetEligibleOfficeTypes } from "@/lib/legislature/chamberOfficeType";
import { getCountryState } from "@/lib/countryState";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import type { CareerEvent } from "@/lib/db/types/character";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { OfficeType } from "@/lib/db/types/character";
import { getUKCabinetCooldownsCollection } from "@/lib/db/collections/ukGovernment";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { cabinetOfficeTypeForCountry } from "@/lib/actions/officeActionBonus";
import { resetCabinetSettingCooldowns } from "@/lib/db/collections/cabinetSettings";
import {
  canHoldAdditionalAppointment,
  roleSlotForPosition,
} from "@/lib/countries/uk/dualMinistry/rules";
import { reconcileUkSharedPool } from "@/lib/cabinet/ministerialActionPool";
import { preserveSurvivingCabinetRow } from "@/lib/countries/uk/dualMinistry/survivor";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";
import type { Document } from "mongodb";

const actionSchema = z
  .object({
    action: z.enum(["appoint", "remove", "resetCooldown"]),
    positionId: z.string(),
    characterId: z
      .string()
      .regex(/^[a-f0-9]{24}$/, "Invalid character ID")
      .optional(),
  })
  .refine((data) => data.action !== "appoint" || !!data.characterId, {
    message: "characterId is required to appoint",
  });

function cabinetOfficeFor(countryId: CountryId, positionId: string): OfficeType {
  return { type: cabinetOfficeTypeForCountry(countryId), positionId } as OfficeType;
}

/**
 * Withdraw any live Senate nomination for a seat. Presidential cabinets seat
 * via cabinetNominations → Senate vote; an admin direct appoint/remove must
 * close any open nomination for the position or the cabinet page's "awaiting
 * Senate vote" banner (and the Senate ballot) would reference a seat that is
 * already filled/vacated. No-op for the parliamentary family (no nominations).
 */
async function withdrawActiveNominations(
  db: Db,
  countryId: CountryId,
  positionId: string
): Promise<void> {
  await cabinetNominationsCollection<Document>(db).updateMany(
    { countryId, positionId, status: { $in: ["active", "proposed"] } },
    { $set: { status: "withdrawn", updatedAt: new Date() } }
  );
}

/** Vacate a seat: delete member rows and restore the holder's office state. */
async function vacateSeat(
  db: Db,
  countryId: CountryId,
  positionId: string
): Promise<{ characterId: ObjectId | null; characterName: string } | null> {
  const member = await getCabinetMembersCollection(db).findOne({ countryId, positionId });
  if (!member) return null;

  const now = new Date();

  await getCabinetMembersCollection(db).deleteOne({ countryId, positionId });

  // A surviving second row keeps a dual holder in cabinet: repoint at it and skip the restore below.
  if (
    member.characterId &&
    (await preserveSurvivingCabinetRow(db, countryId, member.characterId, now))
  ) {
    return { characterId: member.characterId, characterName: member.characterName };
  }

  // Restore the character's currentOffice to their legislative seat (if any)
  // so they keep the right bonuses after leaving cabinet — mirrors the
  // PM-facing fire flow in src/lib/countries/uk/cabinetApi.ts. An NPP-held seat has no
  // character office to restore, so this is skipped for NPP members.
  if (member.characterId) {
    const eligibleOfficeTypes = getCabinetEligibleOfficeTypes(countryId);
    const seat = await electedOfficialsCollection(db).findOne({
      characterId: member.characterId,
      officeType: { $in: eligibleOfficeTypes },
      countryId,
    });
    if (seat) {
      const restoreOffice = { type: seat.officeType, state: seat.state! } as OfficeType;
      await charactersCollection(db).updateOne(
        { _id: member.characterId },
        { $set: { currentOffice: restoreOffice, updatedAt: now } }
      );
    } else {
      await charactersCollection(db).updateOne(
        { _id: member.characterId },
        { $unset: { currentOffice: "" }, $set: { updatedAt: now } }
      );
    }
  }

  return { characterId: member.characterId, characterName: member.characterName };
}

export const POST = withAdminRoute(
  async (_auth, request: Request, { params }: { params: Promise<{ code: string }> }) => {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const parsed = await parseJsonBody(request, actionSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { action, positionId } = parsed.data;

    const db = await getDb();

    const position = getCabinetPositions(countryId).find((p) => p.id === positionId);
    if (!position) {
      throw badRequest("Invalid cabinet position");
    }
    // Era gating (appoint only): admin appointments follow the same rule as
    // player appointments — a seat outside its yearEnabled/yearRetired range
    // cannot be filled. remove/resetCooldown stay available for cleanup of
    // seats that have since retired.
    if (action === "appoint" && !isSeatActive(position, await getLiveGameYear(db))) {
      throw badRequest("This cabinet position does not exist in the current era");
    }
    if (position.isHeadOfGovernment) {
      throw forbidden(
        "The head of government is seated through the Appoint Premier/Prime Minister flow, not cabinet appointments."
      );
    }

    // Runtime government type — consistent with the executive page dispatch,
    // so a converted country's admin tools follow its current cabinet flow.
    const runtime = await getCountryState(db, countryId);
    const isParliamentaryFamily = isParliamentarySystemForGovernmentType(runtime.governmentType);

    if (action === "resetCooldown") {
      await getUKCabinetCooldownsCollection(db).deleteOne({ countryId, positionId });
      return NextResponse.json({
        message: `Appointment cooldown cleared for ${position.name}`,
      });
    }

    if (action === "remove") {
      const removed = await vacateSeat(db, countryId, positionId);
      if (!removed) {
        throw notFound("No cabinet member found for this position");
      }
      if (!isParliamentaryFamily) {
        await withdrawActiveNominations(db, countryId, positionId);
      }
      // Admin removal leaves any existing appointment cooldown untouched and
      // imposes none of its own — like a PM firing, removal is unrestricted.
      return NextResponse.json({
        message: `${removed.characterName} removed from ${position.name}`,
      });
    }

    // action === "appoint"
    const characterId = new ObjectId(parsed.data.characterId!);
    const targetChar = await charactersCollection(db).findOne({ _id: characterId });
    if (!targetChar) {
      throw notFound("Character");
    }
    if (!targetChar.userId) {
      throw forbidden("Can only appoint player characters to cabinet");
    }
    if ((targetChar.countryId ?? COUNTRY_CONFIGS.US.id) !== countryId) {
      throw forbidden("Cabinet members must be citizens of this country");
    }

    // Dual-ministry slot check (issue #2049): UK players may combine one
    // department with one central title; other countries keep one seat each.
    const targetSlot = roleSlotForPosition(countryId, positionId);
    const heldRows = await getCabinetMembersCollection(db)
      .find({ countryId, characterId: targetChar._id })
      .project({ positionId: 1, roleSlot: 1 })
      .toArray();
    const heldSlots = heldRows
      .map((row) => row.roleSlot ?? roleSlotForPosition(countryId, row.positionId))
      .filter((slot): slot is NonNullable<typeof slot> => slot != null);
    // Outside the UK rows carry no slot, so the slot check is vacuous: any other held seat blocks the appointment (same-seat refresh is carved out below).
    if (targetSlot == null && heldRows.some((row) => row.positionId !== positionId)) {
      return errorResponse(409, "This character already holds another cabinet position");
    }
    const holdCheck = canHoldAdditionalAppointment(countryId, heldSlots, targetSlot);
    if (!holdCheck.ok && heldRows.every((row) => row.positionId !== positionId)) {
      return errorResponse(409, holdCheck.reason);
    }

    // Replace semantics: vacate the current holder (if any) first.
    await vacateSeat(db, countryId, positionId);

    const now = new Date();
    const seat = await electedOfficialsCollection(db).findOne({
      characterId: targetChar._id,
      officeType: { $in: getCabinetEligibleOfficeTypes(countryId) },
      countryId,
    });
    const party = seat?.party ?? targetChar.party;

    // Unified collection — feeds the overview, office pages, orders, action
    // regen, and foreign/trade-minister detection. UK rows carry their role
    // slot for the dual-ministry unique index.
    await getCabinetMembersCollection(db).updateOne(
      { countryId, positionId },
      {
        $set: {
          ...(countryId === ("UK" as CountryId) && targetSlot ? { roleSlot: targetSlot } : {}),
          characterId: targetChar._id,
          characterName: targetChar.name,
          party,
          appointedAt: now,
          confirmedAt: now,
          ...initialMinisterialActionFields(now),
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    );

    const cabinetOffice = cabinetOfficeFor(countryId, positionId);
    const careerEvent: CareerEvent = {
      type: "appointed",
      office: cabinetOffice,
      officeLabel: getOfficeLabel(cabinetOffice, countryId),
      party,
      partyCountryId: countryId,
      date: now,
    };
    await charactersCollection(db).updateOne(
      { _id: targetChar._id },
      {
        $set: { currentOffice: cabinetOffice, updatedAt: now },
        $push: { careerHistory: careerEvent },
      }
    );

    // Clear any position cooldown and the predecessor's setting cooldowns so
    // the new holder can act immediately.
    await getUKCabinetCooldownsCollection(db).deleteOne({ countryId, positionId });
    await resetCabinetSettingCooldowns(db, countryId, positionId);

    // Shared pool (issue #2049): recompute from all holder rows and mirror it,
    // so a fresh cap row cannot lift the surviving balance on a second title.
    if (countryId === ("UK" as CountryId)) {
      await reconcileUkSharedPool(db, targetChar._id, now);
    }

    // Presidential seats confirm via the Senate; close any open nomination for
    // this position so a direct admin appointment doesn't leave one dangling.
    if (!isParliamentaryFamily) {
      await withdrawActiveNominations(db, countryId, positionId);
    }

    return NextResponse.json({
      message: `${targetChar.name} appointed as ${position.name}`,
    });
  }
);
