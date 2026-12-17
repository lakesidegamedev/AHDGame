import { senateAppointmentTermEnd } from "../rules/senateAppointmentTerm";
import { restoreParliamentarySeats } from "@/lib/parliament/restoreParliamentarySeats";
import { getLowerChamberOfficeType } from "@/lib/legislature/chamberOfficeType";
import { clearCabinetOnTransition } from "@/lib/cabinetTransition";
import { restoreCharacterOfficeAfterCabinet } from "@/lib/cabinet/restoreOffice";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { withSessionDb, afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { badRequest, conflict, notFound, unauthorized } from "@/lib/api/errors";
import { isSameCountry } from "@/lib/api/sameCountry";
import { createAdminLog } from "@/lib/adminLog";
import { createNotification } from "@/lib/notifications";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { getHeadOfGovernmentOfficeKey, type CountryId } from "@/lib/constants/countries";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { PM_VACANCY_DEADLINE_TURNS } from "@/lib/constants/turnTime";
import { getGameState } from "@/lib/gameState";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { canAppointToSenateSeat } from "@/lib/governors/senateVacancy";
import { US_SENATE_2020 } from "@/lib/constants/historicalSeatsTables";
import { ObjectId, type Db } from "mongodb";
import type { Character, CareerEvent, OfficeType } from "@/lib/db/types/character";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { CountryConfig } from "@/lib/constants/countries";
import type { EligibleSenateAppointeeView } from "@/lib/government/dto/governmentView";
import { captureOfficeTransition } from "@/lib/analytics/officeTransitionAnalytics";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import type { Document } from "mongodb";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { ukCabinetCooldownsCollection } from "@/lib/db/repositories/ukCabinetCooldowns";

export async function adminAppointPrimeMinister(
  db: Db,
  adminUsername: string,
  countryId: CountryId,
  countryConfig: CountryConfig,
  characterId: string | null
): Promise<{ success: true; message: string }> {
  return withSessionDb(db, (tx) =>
    adminAppointPrimeMinisterInTransaction(tx, adminUsername, countryId, countryConfig, characterId)
  );
}

async function adminAppointPrimeMinisterInTransaction(
  db: Db,
  adminUsername: string,
  countryId: CountryId,
  countryConfig: CountryConfig,
  characterId: string | null
): Promise<{ success: true; message: string }> {
  const now = new Date();
  const appointmentTurn = (await getGameState(db))?.currentTurn ?? 0;

  let character: Character | null = null;
  if (characterId) {
    if (!ObjectId.isValid(characterId)) {
      throw badRequest("Invalid characterId");
    }
    character = await charactersCollection(db).findOne({ _id: new ObjectId(characterId) });
    if (!character) {
      throw notFound("Character not found");
    }
    if (!isSameCountry(character, { countryId })) {
      throw badRequest(
        `Only ${countryConfig.name} characters can be appointed ${countryConfig.executiveTitle}`
      );
    }
  }

  const execKey = getHeadOfGovernmentOfficeKey(countryId, await getGameStatePreset(db));
  const formerHolders = await charactersCollection(db)
    .find(
      { "currentOffice.type": execKey, countryId },
      { projection: { party: 1, careerHistory: 1 } }
    )
    .toArray();
  const formerNpps = await nppsCollection(db)
    .find({ countryId, "currentOffice.type": execKey }, { projection: { _id: 1 } })
    .toArray();
  await nppsCollection(db).updateMany(
    { countryId, "currentOffice.type": execKey },
    { $set: { currentOffice: null, updatedAt: now } }
  );
  await restoreParliamentarySeats(
    db,
    countryId,
    [],
    formerNpps.map((n) => n._id),
    now
  );
  await charactersCollection(db).updateMany(
    { "currentOffice.type": execKey, countryId },
    { $set: { currentOffice: null, updatedAt: now } }
  );

  for (const former of formerHolders) {
    if (!character || !former._id.equals(character._id))
      await restoreCharacterOfficeAfterCabinet(db, countryId, former._id, now);
  }

  if (character) {
    const prev = character.currentOffice;
    const pmOffice: OfficeType = {
      type: execKey,
      ...(prev && "state" in prev && typeof prev.state === "string"
        ? {
            state: prev.state,
            ...("constituency" in prev && prev.constituency != null
              ? { constituency: prev.constituency as string }
              : {}),
            ...("constituencyId" in prev && prev.constituencyId != null
              ? { constituencyId: prev.constituencyId as string }
              : {}),
          }
        : {}),
    };
    const pmCareer: CareerEvent = {
      type: "appointed",
      office: pmOffice,
      officeLabel: getOfficeLabel(pmOffice, countryId),
      date: now,
      ...(character.party ? { party: character.party, partyCountryId: countryId } : {}),
    };
    await charactersCollection(db).updateOne(
      { _id: character._id },
      {
        $set: { currentOffice: pmOffice, updatedAt: now },
        ...(character.currentOffice?.type === execKey
          ? {}
          : { $push: { careerHistory: pmCareer } }),
      }
    );
  }

  const govCol = getGovernmentFormationsCollection(db);
  const lowerChamberKey = getLowerChamberOfficeType(countryId);
  if (character) {
    const partySeqId = character.party?.toString();
    let partySeats = 0;
    if (partySeqId) {
      const officials = await electedOfficialsCollection(db)
        .find({
          officeType: lowerChamberKey,
          countryId,
          party: partySeqId,
        })
        .toArray();
      partySeats = officials.reduce((sum, official) => sum + (official.seatsHeld ?? 1), 0);
    }

    await govCol.updateOne(
      { _id: countryId },
      {
        $set: {
          status: "formed",
          formationType: "admin",
          pmCharacterId: character._id,
          pmNppId: null,
          pmName: character.name,
          governingPartyId: partySeqId ?? null,
          totalSeatsSupporting: partySeats,
          lostMajority: false,
          activeVoteId: null,
          formedAt: now,
          snapElectionsUsed: 0,
          lastSnapElectionTurn: null,
          pmVacancyDeadlineTurn: null,
          updatedAt: now,
        },
      },
      { upsert: true }
    );
  } else {
    await govCol.updateOne(
      { _id: countryId },
      {
        $set: {
          status: "pending",
          formationType: null,
          pmCharacterId: null,
          pmNppId: null,
          pmName: null,
          lostMajority: false,
          activeVoteId: null,
          formedAt: null,
          pmVacancyDeadlineTurn: appointmentTurn + PM_VACANCY_DEADLINE_TURNS,
          updatedAt: now,
        },
      }
    );
    await clearCabinetOnTransition(db, countryId);
    await Promise.all([
      cabinetMembersCollection<Document>(db).deleteMany({ countryId }),
      ukCabinetCooldownsCollection<Document>(db).deleteMany({ countryId }),
    ]);
  }

  await afterCommit(db, async () => {
    await Promise.all([
      ...formerHolders
        .filter((holder) => !character || !holder._id.equals(character._id))
        .map((holder) =>
          captureOfficeTransition({
            db: unboundDb(db),
            officeType: execKey,
            transitionType: "lost",
            partyId: holder.party,
            selectionMethod: character ? "appointment" : "removal",
            tenureTurns: 0,
            careerStage: holder.careerHistory?.length ?? 0,
            nationId: countryId,
            turn: appointmentTurn,
            flush: true,
          })
        ),
      ...(character
        ? [
            captureOfficeTransition({
              db: unboundDb(db),
              officeType: execKey,
              transitionType: "gained",
              partyId: character.party,
              selectionMethod: "appointment",
              tenureTurns: 0,
              careerStage: (character.careerHistory?.length ?? 0) + 1,
              nationId: countryId,
              turn: appointmentTurn,
              flush: true,
            }),
          ]
        : []),
    ]);

    await createAdminLog({
      category: "election",
      action: character ? "official_appointed" : "official_removed",
      username: adminUsername,
      characterName: character?.name ?? "—",
      adminUsername,
      details: character
        ? `Appointed ${character.name} as ${countryConfig.name} ${countryConfig.executiveTitle}`
        : `Vacated ${countryConfig.name} ${countryConfig.executiveTitle} position`,
    });

    if (character) {
      await createNotification({
        userId: character.userId,
        type: "system",
        title: `Appointed ${countryConfig.executiveTitle}`,
        message: `You have been appointed ${countryConfig.executiveTitle} of ${countryConfig.name} by an admin.`,
        metadata: { officeType: execKey, type: "executive_appointed" },
      });
    }
  });

  return {
    success: true,
    message: character
      ? `${character.name} appointed as ${countryConfig.executiveTitle}`
      : `${countryConfig.executiveTitle} position vacated`,
  };
}

export async function appointSenator(
  db: Db,
  governorUserId: string,
  input: {
    appointeeId?: string;
    characterId?: string;
    appointeeType: "character" | "npp";
    senateClass: 1 | 2 | 3;
  }
): Promise<{
  success: true;
  appointee: EligibleSenateAppointeeView;
  termEnd: string;
}> {
  const now = new Date();
  const appointmentId = new ObjectId();
  return withSessionDb(db, (tx) =>
    appointSenatorInTransaction(tx, governorUserId, input, now, appointmentId)
  );
}

async function appointSenatorInTransaction(
  db: Db,
  governorUserId: string,
  input: {
    appointeeId?: string;
    characterId?: string;
    appointeeType: "character" | "npp";
    senateClass: 1 | 2 | 3;
  },
  now: Date,
  appointmentId: ObjectId
): Promise<{
  success: true;
  appointee: EligibleSenateAppointeeView;
  termEnd: string;
}> {
  const appointeeIdRaw = input.appointeeId ?? input.characterId;
  if (!appointeeIdRaw || !ObjectId.isValid(appointeeIdRaw)) {
    throw badRequest("appointeeId is required");
  }
  const appointeeId = new ObjectId(appointeeIdRaw);

  const officialsCollection = electedOfficialsCollection(db);
  const charactersHandle = charactersCollection(db);
  const nppDocs = nppsCollection(db);

  const governorCharacter = await charactersHandle.findOne({
    userId: new ObjectId(governorUserId),
  });
  if (!governorCharacter) {
    throw unauthorized("You must be a governor to appoint senators");
  }

  const governorOfficial = await officialsCollection.findOne({
    characterId: governorCharacter._id,
    countryId: "US",
    officeType: "governor",
  });
  if (!governorOfficial || !governorOfficial.state || !governorOfficial.characterId) {
    throw unauthorized("You must be a governor to appoint senators");
  }

  const fence = await officialsCollection.updateOne(
    { _id: governorOfficial._id, characterId: governorCharacter._id },
    { $inc: { senateAppointmentRevision: 1 } }
  );
  if (fence.matchedCount !== 1) throw conflict("The governor changed. Refresh and try again.");

  const validSeat = US_SENATE_2020.some(
    (seat) => seat.state === governorOfficial.state && seat.senateClass === input.senateClass
  );
  if (!validSeat) {
    throw badRequest("No Senate seat exists for this state and class");
  }

  const senateSeat = await officialsCollection.findOne({
    ...officialsCountryScope("US"),
    officeType: "senate",
    state: governorOfficial.state,
    senateClass: input.senateClass,
  });
  if (!canAppointToSenateSeat(senateSeat)) {
    throw badRequest("No vacancy exists for this Senate seat");
  }

  const officeType: OfficeType = {
    type: "senate",
    state: governorOfficial.state,
    senateClass: input.senateClass,
  };

  let appointeeName: string;
  let appointeeParty: string;
  let appointeeUserId: ObjectId | undefined;

  if (input.appointeeType === "npp") {
    const npp = await nppDocs.findOne({ _id: appointeeId });
    if (!npp) {
      throw notFound("NPP not found");
    }
    if (npp.retiredAt) {
      throw badRequest("Cannot appoint a retired NPP");
    }
    if (npp.homeState !== governorOfficial.state) {
      throw badRequest("Appointee must be from your state");
    }
    const existingOffice = await officialsCollection.findOne({ nppId: appointeeId });
    if (existingOffice || npp.currentOffice) {
      throw badRequest("Appointee already holds an elected office");
    }
    appointeeName = npp.name;
    appointeeParty = npp.party;
  } else {
    const appointee = await charactersHandle.findOne({ _id: appointeeId });
    if (!appointee) {
      throw notFound("Character not found");
    }
    if (!appointee.userId) {
      throw badRequest("Character must belong to a player");
    }
    if (appointee.homeState !== governorOfficial.state) {
      throw badRequest("Appointee must be from your state");
    }
    const existingOffice = await officialsCollection.findOne({ characterId: appointeeId });
    if (existingOffice || appointee.currentOffice) {
      throw badRequest("Appointee already holds an elected office");
    }
    appointeeName = appointee.name;
    appointeeParty = appointee.party;
    appointeeUserId = appointee.userId;
  }

  const nextClassElection = await electionsCollection<Document>(db).findOne(
    {
      electionType: "senate",
      state: governorOfficial.state,
      senateClass: input.senateClass,
      status: { $in: ["upcoming", "active"] },
    },
    { sort: { startTime: 1 } }
  );
  const termEnd = new Date(
    senateAppointmentTermEnd(
      now.getTime(),
      nextClassElection?.endTime instanceof Date ? nextClassElection.endTime.getTime() : undefined
    )
  );

  const officialFields: Partial<ElectedOfficial> = {
    countryId: "US",
    officeType: "senate",
    state: governorOfficial.state,
    senateClass: input.senateClass,
    characterId: input.appointeeType === "character" ? appointeeId : null,
    characterName: appointeeName,
    party: appointeeParty,
    isNPP: input.appointeeType === "npp",
    isAppointment: true,
    appointedBy: governorOfficial.characterId,
    electedAt: now,
    termEnds: termEnd,
    updatedAt: now,
  };
  if (input.appointeeType === "npp") {
    officialFields.nppId = appointeeId;
  }

  if (senateSeat) {
    const seated = await officialsCollection.updateOne(
      {
        _id: senateSeat._id,
        characterId: senateSeat.characterId ?? null,
        nppId: senateSeat.nppId ?? null,
      },
      {
        $set: officialFields,
        $unset: input.appointeeType === "character" ? { nppId: "" } : {},
      }
    );
    if (seated.matchedCount !== 1)
      throw conflict("The Senate vacancy changed. Refresh and try again.");
  } else {
    await officialsCollection.insertOne({
      _id: appointmentId,
      createdAt: now,
      ...officialFields,
    } as ElectedOfficial);
  }

  if (input.appointeeType === "npp") {
    await nppDocs.updateOne(
      { _id: appointeeId },
      { $set: { currentOffice: officeType, party: appointeeParty, updatedAt: now } }
    );
  } else {
    await charactersHandle.updateOne(
      { _id: appointeeId },
      { $set: { currentOffice: officeType, updatedAt: now } }
    );
    const gameState = await getGameState(db).catch(() => null);
    await afterCommit(db, () =>
      captureOfficeTransition({
        db: unboundDb(db),
        officeType: "senate",
        transitionType: "gained",
        partyId: appointeeParty,
        selectionMethod: "appointment",
        tenureTurns: 0,
        careerStage: 0,
        nationId: "US",
        turn: gameState?.currentTurn ?? 0,
        iteration: gameState?.iteration,
        flush: true,
      })
    );
  }

  if (appointeeUserId) {
    await afterCommit(db, () =>
      createNotification({
        userId: appointeeUserId,
        title: "Appointed to US Senate",
        message: `You have been appointed as US Senator for ${governorOfficial.state} (Class ${input.senateClass}) until ${termEnd.toLocaleDateString()}.`,
        type: "system",
      })
    );
  }
  if (governorCharacter.userId) {
    await afterCommit(db, () =>
      createNotification({
        userId: governorCharacter.userId,
        title: "Senator Appointed",
        message: `You have appointed ${appointeeName} as US Senator for ${governorOfficial.state}.`,
        type: "system",
      })
    );
  }

  return {
    success: true,
    appointee: {
      appointeeId: appointeeId.toString(),
      appointeeType: input.appointeeType,
      characterId: appointeeId.toString(),
      name: appointeeName,
      party: appointeeParty,
      homeState: governorOfficial.state,
    },
    termEnd: termEnd.toISOString(),
  };
}
