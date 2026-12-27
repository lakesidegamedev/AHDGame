import { nppsCollection } from "@/lib/db/repositories/npps";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { preserveSurvivingCabinetRow } from "@/lib/countries/uk/dualMinistry/survivor";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { conflict } from "@/lib/api/errors";
import { withSessionDb, afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { ObjectId } from "mongodb";
import type { Db } from "@/lib/mongodb";
import type { CareerEvent, OfficeType } from "@/lib/db/types/character";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  getExecutiveOfficialFilter,
  type ExecutiveOfficeType,
} from "@/lib/elections/executiveOfficeFilters";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { governorOfficialFilter } from "@/lib/db/electedOfficialScope";
import { captureOfficeTransition } from "@/lib/analytics/officeTransitionAnalytics";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

/** Record the "removed" career event and clear the character's office. Shared by
 *  the executive and governor removal paths. */
async function recordRemovalOnCharacter(
  db: Db,
  countryId: CountryId,
  office: OfficeType,
  targetCharacterId: ObjectId,
  now: Date
): Promise<void> {
  const character = await charactersCollection(db).findOne(
    { _id: targetCharacterId },
    { projection: { _id: 1, party: 1, careerHistory: 1, currentOffice: 1 } }
  );

  const careerEvent: CareerEvent = {
    type: "removed",
    office,
    officeLabel: getOfficeLabel(office, countryId),
    date: now,
    ...(character?.party ? { party: character.party, partyCountryId: countryId } : {}),
  };

  let replacementOffice: OfficeType | null = null;
  if (character?.currentOffice?.type === office.type) {
    const cabinet = await cabinetMembersCollection(db).findOne({
      countryId,
      characterId: targetCharacterId,
    });
    if (cabinet && countryId === COUNTRY_CONFIGS.US.id)
      replacementOffice = { type: "usCabinet", positionId: cabinet.positionId };
    else {
      const other = await electedOfficialsCollection(db).findOne({
        ...officialsCountryScope(countryId),
        characterId: targetCharacterId,
      });
      if (other)
        replacementOffice = {
          type: other.officeType,
          ...(other.state ? { state: other.state } : {}),
          ...(other.senateClass ? { senateClass: other.senateClass } : {}),
          ...(other.seatsHeld ? { seatsHeld: other.seatsHeld } : {}),
        };
    }
  }
  await charactersCollection(db).updateOne(
    { _id: targetCharacterId },
    {
      $set: {
        ...(character?.currentOffice?.type === office.type
          ? { currentOffice: replacementOffice }
          : {}),
        updatedAt: now,
      },
      $push: { careerHistory: careerEvent },
    }
  );
  const gameState = await gameStateCollection(db)
    .findOne({ _id: "current" }, { projection: { currentTurn: 1, iteration: 1 } })
    .catch(() => null);
  await afterCommit(db, () =>
    captureOfficeTransition({
      db: unboundDb(db),
      officeType: office.type,
      transitionType: "lost",
      partyId: character?.party,
      selectionMethod: "removal",
      tenureTurns: 0,
      careerStage: character?.careerHistory?.length ?? 0,
      nationId: countryId,
      turn: gameState?.currentTurn ?? 0,
      iteration: gameState?.iteration,
      flush: true,
    })
  );
}

/**
 * Vacate an executive seat on impeachment conviction. Mirrors
 * {@link resignExecutiveOffice} but records a "removed" career event. Leaves the
 * seat vacant so the existing `presidentialSuccession` phase promotes the VP the
 * same turn (this must run BEFORE that phase).
 */
export async function removeImpeachedExecutive(
  db: Db,
  countryId: CountryId,
  officeType: ExecutiveOfficeType,
  targetCharacterId: ObjectId,
  now: Date
): Promise<void> {
  return withSessionDb(db, (tx) =>
    removeImpeachedExecutiveInTransaction(tx, countryId, officeType, targetCharacterId, now)
  );
}

async function removeImpeachedExecutiveInTransaction(
  db: Db,
  countryId: CountryId,
  officeType: ExecutiveOfficeType,
  targetCharacterId: ObjectId,
  now: Date
): Promise<void> {
  const removed = await electedOfficialsCollection(db).updateOne(
    { ...getExecutiveOfficialFilter(countryId, officeType), characterId: targetCharacterId },
    {
      $set: { characterId: null, isNPP: false, updatedAt: now },
      $unset: { characterName: "", party: "", nppId: "", electedAt: "" },
    }
  );

  if (removed.matchedCount !== 1)
    throw conflict("The impeachment target no longer holds this office");
  await recordRemovalOnCharacter(db, countryId, { type: officeType }, targetCharacterId, now);
}

/**
 * Vacate a governor's seat on impeachment conviction. Leaves the seat vacant
 * (tombstone `characterId: null`) so the already-merged `byElectionWatcher` turn
 * phase detects the vacancy and spawns a governor by-election to refill it.
 */
export async function removeImpeachedGovernor(
  db: Db,
  countryId: CountryId,
  state: string,
  targetCharacterId: ObjectId,
  now: Date
): Promise<void> {
  return withSessionDb(db, (tx) =>
    removeImpeachedGovernorInTransaction(tx, countryId, state, targetCharacterId, now)
  );
}

async function removeImpeachedGovernorInTransaction(
  db: Db,
  countryId: CountryId,
  state: string,
  targetCharacterId: ObjectId,
  now: Date
): Promise<void> {
  const removed = await electedOfficialsCollection(db).updateOne(
    { ...governorOfficialFilter(countryId, state), characterId: targetCharacterId },
    {
      $set: { characterId: null, isNPP: false, updatedAt: now },
      $unset: { characterName: "", party: "", nppId: "", electedAt: "" },
    }
  );

  if (removed.matchedCount !== 1)
    throw conflict("The impeachment target no longer holds this office");
  await recordRemovalOnCharacter(
    db,
    countryId,
    { type: "governor", state },
    targetCharacterId,
    now
  );
}

/** Vacate only the confirmed appointment named by the case. */
export async function removeImpeachedCabinetMember(
  db: Db,
  memberId: ObjectId,
  target: { kind: "character" | "npp"; id: ObjectId },
  now: Date
): Promise<void> {
  const members = cabinetMembersCollection(db);
  const member = await members.findOne({
    _id: memberId,
    countryId: "US",
    ...(target.kind === "npp"
      ? { characterId: null, isNPP: true, nppId: target.id }
      : { characterId: target.id, isNPP: { $ne: true } }),
    acting: { $ne: true },
  });
  if (!member)
    throw conflict("The impeachment target no longer holds this confirmed cabinet appointment");
  const removed = await members.deleteOne({
    _id: memberId,
    countryId: "US",
    ...(target.kind === "npp"
      ? { characterId: null, isNPP: true, nppId: target.id }
      : { characterId: target.id, isNPP: { $ne: true } }),
    acting: { $ne: true },
  });
  if (removed.deletedCount !== 1) throw conflict("The cabinet appointment changed");
  if (target.kind === "npp") {
    const otherCabinet = await members.findOne({ countryId: "US", nppId: target.id, isNPP: true });
    const otherOffice = await electedOfficialsCollection(db).findOne({
      ...officialsCountryScope("US"),
      nppId: target.id,
    });
    const restored = otherCabinet
      ? { type: "usCabinet", positionId: otherCabinet.positionId }
      : otherOffice
        ? {
            type: otherOffice.officeType,
            ...(otherOffice.state ? { state: otherOffice.state } : {}),
          }
        : null;
    await nppsCollection(db).updateOne(
      {
        _id: target.id,
        "currentOffice.type": "usCabinet",
        "currentOffice.positionId": member.positionId,
      },
      { $set: { currentOffice: restored, updatedAt: now } }
    );
    return;
  }
  const characterId = target.id;
  const character = await charactersCollection(db).findOne(
    { _id: characterId },
    { projection: { currentOffice: 1, party: 1 } }
  );
  const removedOffice: OfficeType = { type: "usCabinet", positionId: member.positionId };
  await charactersCollection(db).updateOne(
    { _id: characterId },
    {
      $push: {
        careerHistory: {
          type: "removed",
          office: removedOffice,
          officeLabel: getOfficeLabel(removedOffice, "US"),
          date: now,
          ...(character?.party ? { party: character.party, partyCountryId: "US" } : {}),
        },
      },
    }
  );
  const office = character?.currentOffice;
  if (
    office?.type === "usCabinet" &&
    "positionId" in office &&
    office.positionId === member.positionId
  ) {
    if (!(await preserveSurvivingCabinetRow(db, "US", characterId, now))) {
      const other = await electedOfficialsCollection(db).findOne({
        ...officialsCountryScope("US"),
        characterId,
      });
      const restored = other
        ? {
            type: other.officeType,
            ...(other.state ? { state: other.state } : {}),
            ...(other.senateClass ? { senateClass: other.senateClass } : {}),
            ...(other.seatsHeld ? { seatsHeld: other.seatsHeld } : {}),
          }
        : null;
      await charactersCollection(db).updateOne(
        {
          _id: characterId,
          "currentOffice.type": "usCabinet",
          "currentOffice.positionId": member.positionId,
        },
        { $set: { currentOffice: restored, updatedAt: now } }
      );
    }
  }
}
