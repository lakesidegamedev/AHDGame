import { withAdminRoute } from "@/lib/api/withAdminAuth";
/**
 * POST /api/admin/country/[code]/region/[id]/assign-seat
 * Admin: assign a politician to a seat in a region.
 * Moved from /api/admin/state/[id]/assign-seat.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { parseObjectId } from "@/lib/utils/objectId";
import { parseJsonBody } from "@/lib/api/validate";
import { adminAssignSeatSchema } from "@/lib/api/schemas/admin";
import {
  COUNTRY_CONFIGS,
  getRegionAppointableSeats,
  type CountryId,
  type RegionAppointableSeatSpec,
} from "@/lib/constants/countries";
import { subNationalChamberSeats } from "@/lib/constants/states";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { State } from "@/lib/db/types/state";
import { errorResponse } from "@/lib/api/errors";
import type { Db } from "mongodb";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Document } from "mongodb";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

/** Seat total for a multi-seat group, read from the resolved State field. */
function totalForSpec(
  spec: RegionAppointableSeatSpec,
  state: State,
  countryId: CountryId,
  preset: string | undefined
): number {
  // The sub-national chamber is country-resolved: for CN it is the elected
  // People's Congress (not `stateSenateSeats`, which is the appointed CPPCC).
  if (spec.kind === "subNationalChamber") return subNationalChamberSeats(countryId, state, preset);
  if (spec.totalsByRegion) return spec.totalsByRegion[state._id] ?? 0;
  if (spec.totalField === "houseDistricts") return state.houseDistricts ?? 0;
  if (spec.totalField === "stateSenateSeats") return state.stateSenateSeats ?? 0;
  return 0;
}

/**
 * After $inc-ing seats onto an existing official, delete vacant records
 * (characterId=null, nppId absent) in that state/officeType whose seatsHeld
 * is now stale and no longer represents a real vacancy.
 */
async function cleanupVacantRecords(db: Db, stateId: string, officeType: string): Promise<void> {
  await electedOfficialsCollection<Document>(db).deleteMany({
    state: stateId,
    officeType,
    characterId: null,
    nppId: { $exists: false },
  });
}

/** Stamp the assigned office onto the actor's `currentOffice` (character or NPP). */
async function setCurrentOffice(
  db: Db,
  actor: { isNPP: boolean; nppId: ObjectId | null; characterId: ObjectId | null },
  currentOffice: { type: string; state: string; seatsHeld?: number }
): Promise<void> {
  if (actor.isNPP && actor.nppId) {
    await nppsCollection(db).updateOne({ _id: actor.nppId }, { $set: { currentOffice } });
  } else if (actor.characterId) {
    await charactersCollection(db).updateOne(
      { _id: actor.characterId },
      { $set: { currentOffice } }
    );
  }
}

export const POST = withAdminRoute(
  async (
    _auth,
    request: Request,
    { params }: { params: Promise<{ code: string; id: string }> }
  ) => {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(404, "Invalid country code");
    }

    const stateId = id;

    const parsed = await parseJsonBody(request, adminAssignSeatSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { seatType, senateClass, entityId, entityType, seatsToAssign } = parsed.data;

    const db = await getDb();
    const now = new Date();

    // Verify state exists
    const state = await statesCollection(db).findOne({ _id: stateId, countryId });
    if (!state) {
      return errorResponse(404, "State not found");
    }

    // Get entity details
    let characterName: string;
    let party: string;
    let characterId: ObjectId | null = null;
    let nppId: ObjectId | null = null;
    let isNPP = false;

    const entityOid = parseObjectId(entityId);
    if (!entityOid) {
      return errorResponse(400, "Invalid entity ID");
    }

    if (entityType === "player") {
      const character = await charactersCollection(db).findOne({
        _id: entityOid,
      });
      if (!character) {
        return errorResponse(404, "Player not found");
      }
      characterName = character.name;
      party = character.party;
      characterId = character._id;
    } else {
      const npp = await nppsCollection(db).findOne({
        _id: entityOid,
      });
      if (!npp) {
        return errorResponse(404, "NPP not found");
      }
      characterName = npp.name;
      party = npp.party;
      nppId = npp._id;
      isNPP = true;
    }

    // Resolve the requested seat against the country's region-appointable
    // offices — `seatType` IS the officeType key (governor / senate / house /
    // npcDelegate / peoplesCongress / …). No hardcoded US offices.
    const spec = getRegionAppointableSeats(countryId).find((s) => s.officeType === seatType);
    if (!spec) {
      return errorResponse(400, `${seatType} is not an appointable seat in ${state.name}`);
    }

    const officeType = spec.officeType;
    // Helpers for the per-actor identity match on existing-office lookups.
    const actorMatch = isNPP ? { nppId: nppId! } : { characterId: characterId! };

    // ── Single-seat upper chamber (US Senate): one holder per class ──────────
    if (spec.kind === "classedUpper") {
      const existingHolder = await electedOfficialsCollection<Document>(db).findOne({
        state: stateId,
        officeType,
        senateClass,
        $or: [{ characterId: { $ne: null } }, { nppId: { $ne: null } }],
      });
      if (existingHolder) {
        return errorResponse(400, `This ${spec.label} seat is already filled`);
      }
      const alreadyHolds = await electedOfficialsCollection<Document>(db).findOne({
        officeType,
        ...actorMatch,
      });
      if (alreadyHolds) {
        return errorResponse(400, `This politician already holds a ${spec.label} seat`);
      }

      await electedOfficialsCollection<Document>(db).updateOne(
        { state: stateId, officeType, senateClass },
        {
          $set: {
            characterId: characterId ?? null,
            nppId: nppId ?? null,
            isNPP,
            characterName,
            party,
            electedAt: now,
            updatedAt: now,
          },
          $setOnInsert: {
            state: stateId,
            officeType,
            senateClass,
            seatsHeld: 1,
            countryId,
            createdAt: now,
          },
        },
        { upsert: true }
      );
      await setCurrentOffice(
        db,
        { isNPP, nppId, characterId },
        { type: officeType, state: stateId }
      );

      return NextResponse.json({
        success: true,
        message: `${characterName} assigned as ${spec.label} (Class ${senateClass}) for ${state.name}`,
      });
    }

    // ── Single-seat regional executive (governor / minister-president) ───────
    if (spec.kind === "executive") {
      const existingHolder = await electedOfficialsCollection<Document>(db).findOne({
        state: stateId,
        officeType,
        $or: [{ characterId: { $ne: null } }, { nppId: { $ne: null } }],
      });
      if (existingHolder) {
        return errorResponse(400, `${spec.label} seat is already filled`);
      }
      const alreadyHolds = await electedOfficialsCollection<Document>(db).findOne({
        officeType,
        ...actorMatch,
      });
      if (alreadyHolds) {
        return errorResponse(400, `This politician already holds a ${spec.label} seat`);
      }

      await electedOfficialsCollection<Document>(db).updateOne(
        { state: stateId, officeType },
        {
          $set: {
            characterId: characterId ?? null,
            nppId: nppId ?? null,
            isNPP,
            characterName,
            party,
            electedAt: now,
            updatedAt: now,
          },
          $setOnInsert: { state: stateId, officeType, seatsHeld: 1, countryId, createdAt: now },
        },
        { upsert: true }
      );
      await setCurrentOffice(
        db,
        { isNPP, nppId, characterId },
        { type: officeType, state: stateId }
      );

      return NextResponse.json({
        success: true,
        message: `${characterName} assigned as ${spec.label} of ${state.name}`,
      });
    }

    // ── Multi-seat chamber (federal lower or sub-national legislature) ───────
    const preset = await getGameStatePreset(db);
    const republicTotal =
      countryHasFeature("ruAdmin", countryId) && spec.officeType === "nationalitiesDeputy"
        ? await (
            await import("@/lib/countries/ru/resolveNationalitiesSeatTotal")
          ).resolveNationalitiesSeatTotal(db, state._id, preset)
        : null;
    const totalSeats = republicTotal ?? totalForSpec(spec, state, countryId, preset);
    if (totalSeats === 0) {
      return errorResponse(400, `${state.name} has no ${spec.label} seats`);
    }

    const filledOfficials = (await electedOfficialsCollection<Document>(db)
      .find({
        state: stateId,
        officeType,
        $or: [{ characterId: { $ne: null } }, { nppId: { $ne: null } }],
      })
      .toArray()) as ElectedOfficial[];
    const filledSeats = filledOfficials.reduce((sum, o) => sum + (o.seatsHeld ?? 1), 0);
    const vacantSeats = totalSeats - filledSeats;

    if (seatsToAssign > vacantSeats) {
      return errorResponse(400, `Only ${vacantSeats} vacant ${spec.label} seat(s) available`);
    }

    const existingOffice = (await electedOfficialsCollection<Document>(db).findOne({
      state: stateId,
      officeType,
      ...actorMatch,
    })) as ElectedOfficial | null;

    if (existingOffice) {
      await electedOfficialsCollection<Document>(db).updateOne(
        { _id: existingOffice._id },
        { $inc: { seatsHeld: seatsToAssign }, $set: { updatedAt: now } }
      );
      const newSeatsHeld = (existingOffice.seatsHeld ?? 1) + seatsToAssign;
      await setCurrentOffice(
        db,
        { isNPP, nppId, characterId },
        { type: officeType, state: stateId, seatsHeld: newSeatsHeld }
      );
      await cleanupVacantRecords(db, stateId, officeType);

      return NextResponse.json({
        success: true,
        message: `${characterName} assigned ${seatsToAssign} additional ${spec.label} seat(s) in ${state.name} (total: ${newSeatsHeld})`,
      });
    }

    await electedOfficialsCollection<Document>(db).insertOne({
      _id: new ObjectId(),
      state: stateId,
      officeType,
      isAppointment: false,
      seatsHeld: seatsToAssign,
      characterId: characterId ?? null,
      nppId: nppId ?? null,
      isNPP,
      characterName,
      party,
      countryId,
      electedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await setCurrentOffice(
      db,
      { isNPP, nppId, characterId },
      { type: officeType, state: stateId, seatsHeld: seatsToAssign }
    );

    return NextResponse.json({
      success: true,
      message: `${characterName} assigned ${seatsToAssign} ${spec.label} seat(s) in ${state.name}`,
    });
  }
);
