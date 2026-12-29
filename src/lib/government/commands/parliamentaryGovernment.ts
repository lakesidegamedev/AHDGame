import { withSessionDb, afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { ApiError, badRequest, forbidden, notFound } from "@/lib/api/errors";
import { createNotification } from "@/lib/notifications";
import { clearWhippedFromVote } from "@/lib/congress/clearWhippedVote";
import { buildEmbeddedVoteTallyUpdate } from "@/lib/votes/embeddedVoteTally";
import { getGameTime } from "@/lib/time/gameTime";
import { getGameStateCore } from "@/lib/gameState";
import { checkAppointmentEligibility, isVoteClosed } from "@/lib/turn/parliamentaryGovernment";
import {
  previewSnapElection,
  triggerSnapElection,
  SnapElectionError,
  type SnapElectionPreview,
} from "@/lib/elections/resolution/snapElection";
import {
  PM_VOTE_DURATION_HOURS,
  NO_CONFIDENCE_COOLDOWN_TURNS,
} from "@/lib/constants/governmentFormation";
import {
  getGovernmentFormationsCollection,
  getNoConfidenceVotesCollection,
  getPMAppointmentVotesCollection,
} from "@/lib/db/collections/governmentFormation";
import { getParliamentaryCountryConfig } from "@/lib/government/parliamentaryCountry";
import {
  activeAppointmentVoteFilter,
  activeMemberPmVoteFilter,
} from "@/lib/government/appointmentVoteDedup";
import { pmMemberNominationSeat } from "@/lib/government/pmMemberNomination";
import { tallySeatsByParty } from "@/lib/turn/parliamentaryGovernment";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { canTriggerNoConfidence } from "@/lib/turn/onePartyConstraints";
import { getCountryState } from "@/lib/countryState";
import { ObjectId, type Db, type Document } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { CountryId } from "@/lib/constants/countries";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";

export async function proposePmAppointment(
  db: Db,
  countryId: CountryId,
  nominator: Pick<Character, "_id" | "name">,
  nomineeCharacterId: string
): Promise<{ success: true; voteId: string }> {
  getParliamentaryCountryConfig(countryId);
  const offices = await loadRuntimeCountryOffices(db, countryId);
  const countryConfig = offices.config;
  const gameTime = await getGameTime();
  const govFormationExists = await getGovernmentFormationsCollection(db).findOne(
    { _id: countryId },
    { projection: { _id: 1 } }
  );
  if (!govFormationExists) {
    throw notFound("Government formation record not found");
  }
  const nominationLockId = new ObjectId();

  const nominationLock = await getGovernmentFormationsCollection(db).findOneAndUpdate(
    {
      _id: countryId,
      $or: [
        { pmAppointmentNominationLockExpiresAt: null },
        { pmAppointmentNominationLockExpiresAt: { $exists: false } },
        { pmAppointmentNominationLockExpiresAt: { $lte: new Date() } },
      ],
    },
    {
      $set: {
        pmAppointmentNominationLockId: nominationLockId,
        pmAppointmentNominationLockExpiresAt: new Date(Date.now() + 30_000),
        updatedAt: gameTime.effectiveNow,
      },
    },
    { returnDocument: "after" }
  );
  if (!nominationLock) {
    throw new ApiError(409, "Another PM appointment nomination is currently being processed");
  }

  try {
    const govFormation = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
    if (!govFormation) {
      throw notFound("Government formation record not found");
    }
    if (govFormation.status !== "pending") {
      const activeVonc = await getNoConfidenceVotesCollection(db).findOne({
        countryId,
        status: "active",
      });
      if (!activeVonc) {
        throw badRequest(
          "PM appointment is only available when government formation is pending or a vote of no confidence is active"
        );
      }
    }
    const eligibility = await checkAppointmentEligibility(
      db,
      countryId,
      nominator._id,
      govFormation.majorityThreshold
    );
    const memberSeat = await pmMemberNominationSeat(
      db,
      countryId,
      nominator._id,
      offices.lowerOfficeType
    );
    if (!eligibility.eligible && !memberSeat) {
      throw forbidden(
        "Only an eligible Party Chair or Coalition Chair can nominate a PM candidate"
      );
    }

    const nomineeId = new ObjectId(nomineeCharacterId);
    const nomineeChar = await charactersCollection<{
      _id: ObjectId;
      name: string;
      party?: string;
      userId?: ObjectId;
    }>(db).findOne({ _id: nomineeId, userId: { $exists: true } });
    if (!nomineeChar) {
      throw notFound("Nominee not found or is not a player character");
    }

    const lowerChamberKey = offices.lowerOfficeType;
    const nomineeOfficial = await electedOfficialsCollection(db).findOne({
      characterId: nomineeId,
      countryId,
      officeType: lowerChamberKey,
      isNPP: { $ne: true },
    });
    if (!nomineeOfficial) {
      throw badRequest(
        `Nominee must be an elected ${countryConfig.legislature.lowerChamber.name} member`
      );
    }

    const nomineePartyStr = nomineeOfficial.party ?? nomineeChar.party ?? "";
    const nomineePartyId = parseInt(nomineePartyStr, 10);
    const chairCanNominate =
      eligibility.eligible && eligibility.qualifyingPartyIds.includes(nomineePartyId);
    let memberPath = !!memberSeat && !chairCanNominate;
    if (memberSeat && chairCanNominate && eligibility.eligible) {
      const existingChairVote = await getPMAppointmentVotesCollection(db).findOne(
        activeAppointmentVoteFilter(countryId, eligibility, nominator._id, "primeMinister")
      );
      if (existingChairVote && !existingChairVote.nominatedByCharacterId?.equals(nominator._id))
        memberPath = true;
    }
    if (!chairCanNominate && !memberPath) {
      throw forbidden(
        eligibility.eligible && eligibility.coalitionId != null
          ? "Nominee must be a member of one of the coalition parties"
          : "Nominee must be a member of your party"
      );
    }
    const existingFilter = memberPath
      ? activeMemberPmVoteFilter(countryId, nominator._id)
      : activeAppointmentVoteFilter(
          countryId,
          eligibility as Extract<typeof eligibility, { eligible: true }>,
          nominator._id,
          "primeMinister"
        );
    const existingVote = await getPMAppointmentVotesCollection(db).findOne(existingFilter);
    if (existingVote) {
      throw badRequest(
        existingVote.nominatedByCharacterId?.equals(nominator._id) || memberPath
          ? "You already have an active appointment vote"
          : eligibility.eligible && eligibility.coalitionId != null
            ? "Your coalition already has an active appointment vote"
            : "Your party already has an active appointment vote"
      );
    }
    const partyForVote = memberPath ? (nomineeOfficial.party ?? "") : nomineePartyStr;
    const formationType = eligibility.eligible ? eligibility.formationType : "minority";

    const now = new Date(gameTime.effectiveNow);
    const closesAt = new Date(now.getTime() + PM_VOTE_DURATION_HOURS * 3_600_000);
    const voteDoc = {
      _id: new ObjectId(),
      countryId,
      nomineeCharacterId: nomineeId,
      nomineeName: nomineeChar.name,
      nomineePartyId: partyForVote,
      nominatedByCharacterId: nominator._id,
      formationType,
      coalitionId: memberPath ? null : eligibility.eligible ? eligibility.coalitionId : null,
      coalitionPartyIds: memberPath
        ? null
        : eligibility.eligible
          ? eligibility.coalitionPartyIds
          : null,
      ...(memberPath ? { nominationMode: "member" as const } : {}),
      votesFor: 0,
      votesAgainst: 0,
      votes: {} as Record<string, "aye" | "nay">,
      status: "active" as const,
      openedAt: now,
      closesAt,
      closesOnTurn: gameTime.currentTurn + PM_VOTE_DURATION_HOURS,
      closedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    if (memberPath && memberSeat) {
      return await withSessionDb(db, async (tx) => {
        const currentFormation = await getGovernmentFormationsCollection(tx).findOneAndUpdate(
          { _id: countryId, pmAppointmentNominationLockId: nominationLockId },
          { $inc: { pmAppointmentNominationRevision: 1 } },
          { returnDocument: "after" }
        );
        if (!currentFormation) throw new ApiError(409, "The nomination changed. Try again.");
        if (currentFormation.status !== "pending") {
          const activeVote = await getNoConfidenceVotesCollection(tx).findOneAndUpdate(
            { countryId, status: "active" },
            { $inc: { pmAppointmentNominationRevision: 1 } },
            { returnDocument: "after" }
          );
          if (!activeVote)
            throw badRequest(
              "PM appointment is only available when government formation is pending or a vote of no confidence is active"
            );
        }
        const seats = electedOfficialsCollection<Document>(tx);
        const uniqueIds = [
          ...new Set([memberSeat._id.toString(), nomineeOfficial._id.toString()]),
        ].map((id) => new ObjectId(id));
        const guarded = await seats.updateMany(
          {
            _id: { $in: uniqueIds },
            countryId,
            officeType: offices.lowerOfficeType,
            isNPP: { $ne: true },
          },
          { $inc: { pmNominationFence: 1 } }
        );
        if (guarded.matchedCount !== uniqueIds.length)
          throw forbidden("The filer or nominee no longer holds a lower-house seat");
        const stillNominee = await seats.findOne({
          _id: nomineeOfficial._id,
          characterId: nomineeId,
          countryId,
          officeType: offices.lowerOfficeType,
          party: nomineeOfficial.party ?? null,
        });
        const stillFiler = await seats.findOne({
          _id: memberSeat._id,
          characterId: nominator._id,
          countryId,
          officeType: offices.lowerOfficeType,
        });
        if (!stillNominee || !stillFiler)
          throw forbidden("The filer or nominee no longer holds a lower-house seat");
        if (
          await getPMAppointmentVotesCollection(tx).findOne(
            activeMemberPmVoteFilter(countryId, nominator._id)
          )
        )
          throw badRequest("You already have an active appointment vote");
        if (
          await getPMAppointmentVotesCollection(tx).findOne({
            countryId,
            status: "active",
            office: { $exists: false },
            nominationMode: "member",
            nomineeCharacterId: nomineeId,
          })
        )
          throw badRequest("This nominee already has an active member appointment vote");
        const currentSeats = await tallySeatsByParty(tx, countryId);
        const memberFormation =
          (currentSeats[partyForVote] ?? 0) >= currentFormation.majorityThreshold
            ? "majority"
            : "minority";
        const voteResult = await getPMAppointmentVotesCollection(tx).insertOne({
          ...voteDoc,
          formationType: memberFormation,
        });
        return { success: true as const, voteId: voteResult.insertedId.toString() };
      });
    }
    const voteResult = await getPMAppointmentVotesCollection(db).insertOne(voteDoc);
    return { success: true, voteId: voteResult.insertedId.toString() };
  } finally {
    await getGovernmentFormationsCollection(db).updateOne(
      { _id: countryId, pmAppointmentNominationLockId: nominationLockId },
      {
        $set: {
          pmAppointmentNominationLockExpiresAt: null,
          updatedAt: new Date(),
        },
        $unset: { pmAppointmentNominationLockId: "" },
      }
    );
  }
}

/**
 * Nominate a candidate for a legislature-appointed ceremonial head of state
 * (RU Chairman of the Presidium — spec §2.3). Mirrors proposePmAppointment
 * with three differences: gated on `headOfStateSelection ===
 * "legislatureAppointment"`; available only while the office is VACANT
 * (post-convocation), independent of formation status; and the nominee may
 * hold a seat in EITHER chamber (the vote is a joint sitting).
 */
export async function proposeHosAppointment(
  db: Db,
  countryId: CountryId,
  nominator: Pick<Character, "_id" | "name">,
  nomineeCharacterId: string,
  nomineeNppId?: string
): Promise<{ success: true; voteId: string }> {
  getParliamentaryCountryConfig(countryId);
  const offices = await loadRuntimeCountryOffices(db, countryId);
  const config = offices.config;
  if (config.headOfStateSelection !== "legislatureAppointment") {
    throw badRequest("This country's head of state is not appointed by the legislature");
  }
  const gameTime = await getGameTime();

  const govFormation = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  if (!govFormation) {
    throw notFound("Government formation record not found");
  }
  if (govFormation.hosCharacterId != null || govFormation.hosNppId != null) {
    throw badRequest(`The office of ${config.headOfStateTitle} is currently filled`);
  }

  const eligibility = await checkAppointmentEligibility(
    db,
    countryId,
    nominator._id,
    govFormation.majorityThreshold
  );
  if (!eligibility.eligible) {
    throw forbidden(
      `Only an eligible Party Chair or Coalition Chair can nominate a ${config.headOfStateTitle} candidate`
    );
  }

  // One active head-of-state vote per party/coalition (PM dedup parity).
  const existingVote = await getPMAppointmentVotesCollection(db).findOne(
    activeAppointmentVoteFilter(countryId, eligibility, nominator._id, "headOfState")
  );
  if (existingVote) {
    throw badRequest(
      existingVote.nominatedByCharacterId?.equals(nominator._id)
        ? "You already have an active head-of-state appointment vote"
        : eligibility.coalitionId != null
          ? "Your coalition already has an active head-of-state appointment vote"
          : "Your party already has an active head-of-state appointment vote"
    );
  }

  // Nominee is either a player character or an NPP holding a joint-sitting
  // seat. Follows the cabinet/SCOTUS nomineeMode pattern.
  const jointOffices = offices.jointSittingOfficeTypes;
  let nomineeId: ObjectId | null = null;
  let nomineeNppOid: ObjectId | null = null;
  let nomineeName: string;
  let nomineePartyStr: string;
  if (nomineeNppId) {
    nomineeNppOid = new ObjectId(nomineeNppId);
    const nomineeNpp = await nppsCollection<{ _id: ObjectId; name: string; party?: string }>(
      db
    ).findOne({ _id: nomineeNppOid });
    if (!nomineeNpp) {
      throw notFound("Nominee NPP not found");
    }
    const nomineeOfficial = await electedOfficialsCollection(db).findOne({
      nppId: nomineeNppOid,
      countryId,
      officeType: { $in: jointOffices },
    });
    if (!nomineeOfficial) {
      throw badRequest("Nominee must hold a seat in the legislature");
    }
    nomineeName = nomineeNpp.name;
    nomineePartyStr = nomineeOfficial.party ?? nomineeNpp.party ?? "";
  } else {
    nomineeId = new ObjectId(nomineeCharacterId);
    const nomineeChar = await charactersCollection<{
      _id: ObjectId;
      name: string;
      party?: string;
      userId?: ObjectId;
    }>(db).findOne({ _id: nomineeId, userId: { $exists: true } });
    if (!nomineeChar) {
      throw notFound("Nominee not found or is not a player character");
    }

    // Joint sitting: the nominee may sit in either Supreme Soviet chamber.
    const nomineeOfficial = await electedOfficialsCollection(db).findOne({
      characterId: nomineeId,
      countryId,
      officeType: { $in: jointOffices },
    });
    if (!nomineeOfficial) {
      throw badRequest("Nominee must hold a seat in the legislature");
    }
    nomineeName = nomineeChar.name;
    nomineePartyStr = nomineeOfficial.party ?? nomineeChar.party ?? "";
  }
  const nomineePartyId = parseInt(nomineePartyStr, 10);
  if (!eligibility.qualifyingPartyIds.includes(nomineePartyId)) {
    throw forbidden(
      eligibility.coalitionId != null
        ? "Nominee must be a member of one of the coalition parties"
        : "Nominee must be a member of your party"
    );
  }

  const now = new Date(gameTime.effectiveNow);
  const closesAt = new Date(now.getTime() + PM_VOTE_DURATION_HOURS * 3_600_000);
  const voteDoc = {
    _id: new ObjectId(),
    countryId,
    office: "headOfState" as const,
    nomineeCharacterId: nomineeId,
    nomineeNppId: nomineeNppOid,
    nomineeMode: (nomineeNppOid ? "npp" : "character") as "character" | "npp",
    nomineeName,
    nomineePartyId: nomineePartyStr,
    nominatedByCharacterId: nominator._id,
    formationType: eligibility.formationType,
    coalitionId: eligibility.coalitionId,
    coalitionPartyIds: eligibility.coalitionPartyIds,
    votesFor: 0,
    votesAgainst: 0,
    votes: {} as Record<string, "aye" | "nay">,
    status: "active" as const,
    openedAt: now,
    closesAt,
    closesOnTurn: gameTime.currentTurn + PM_VOTE_DURATION_HOURS,
    closedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const voteResult = await getPMAppointmentVotesCollection(db).insertOne(voteDoc);
  return { success: true, voteId: voteResult.insertedId.toString() };
}

export async function castPmAppointmentVote(
  db: Db,
  countryId: CountryId,
  character: Pick<Character, "_id">,
  voteIdParam: string,
  vote: "aye" | "nay"
): Promise<{ success: true; votesFor: number; votesAgainst: number }> {
  getParliamentaryCountryConfig(countryId);
  const offices = await loadRuntimeCountryOffices(db, countryId);
  const countryConfig = offices.config;
  if (!ObjectId.isValid(voteIdParam)) {
    throw badRequest("Invalid vote ID format");
  }
  const voteId = new ObjectId(voteIdParam);

  const voteDoc = await getPMAppointmentVotesCollection(db).findOne({ _id: voteId, countryId });
  if (!voteDoc) {
    throw notFound("PM appointment vote not found");
  }
  if (voteDoc.status !== "active") {
    throw badRequest("This vote has already closed");
  }
  if (
    voteDoc.office === "headOfState" &&
    countryConfig.headOfStateSelection !== "legislatureAppointment"
  ) {
    throw badRequest(
      "The current constitution does not allow legislative head-of-state appointment"
    );
  }
  // closesAt is anchored to the game clock at write time, so the window check
  // must compare against gameTime.effectiveNow to stay consistent under drift.
  const appointmentGameTime = await getGameTime();
  if (isVoteClosed(voteDoc, appointmentGameTime.currentTurn, appointmentGameTime.effectiveNow)) {
    throw badRequest("The voting window has closed");
  }

  // Head-of-state votes are a JOINT sitting — members of either chamber vote.
  const voterOfficeTypes =
    voteDoc.office === "headOfState" ? offices.jointSittingOfficeTypes : [offices.lowerOfficeType];
  const voterOfficial = await electedOfficialsCollection(db).findOne({
    characterId: character._id,
    countryId,
    officeType: { $in: voterOfficeTypes },
  });
  if (!voterOfficial) {
    throw forbidden(
      voteDoc.office === "headOfState"
        ? "You must be a seated member of the legislature to vote on this appointment"
        : `You must be an elected ${countryConfig.legislature.lowerChamber.name} member to vote on a PM appointment`
    );
  }

  const updateResult = await getPMAppointmentVotesCollection(db).updateOne(
    { _id: voteId, countryId, status: "active" },
    buildEmbeddedVoteTallyUpdate({
      voteField: "votes",
      voteKey: character._id.toString(),
      vote,
      tallyFieldByVote: { aye: "votesFor", nay: "votesAgainst" },
      updatedAt: new Date(),
      weight: voterOfficial.seatsHeld ?? 1,
    })
  );
  if (updateResult.matchedCount === 0) {
    throw badRequest("This vote has already closed");
  }

  await clearWhippedFromVote(db, "pmAppointmentVotes", voteId, character._id);
  const updatedVote = await getPMAppointmentVotesCollection(db).findOne({ _id: voteId, countryId });

  return {
    success: true,
    votesFor: updatedVote?.votesFor ?? 0,
    votesAgainst: updatedVote?.votesAgainst ?? 0,
  };
}

export async function proposeNoConfidence(
  db: Db,
  countryId: CountryId,
  proposerUserId: string,
  proposer: Pick<Character, "_id" | "name">
): Promise<{ success: true; voteId: string }> {
  return withSessionDb(db, (tx) =>
    proposeNoConfidenceInTransaction(tx, countryId, proposerUserId, proposer)
  );
}

async function proposeNoConfidenceInTransaction(
  db: Db,
  countryId: CountryId,
  proposerUserId: string,
  proposer: Pick<Character, "_id" | "name">
): Promise<{ success: true; voteId: string }> {
  getParliamentaryCountryConfig(countryId);
  const offices = await loadRuntimeCountryOffices(db, countryId);
  const countryConfig = offices.config;
  const gameTime = await getGameTime();

  const govFormation = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  if (!govFormation) {
    throw notFound("Government formation record not found");
  }
  if (govFormation.status !== "formed" || (!govFormation.pmCharacterId && !govFormation.pmNppId)) {
    throw badRequest(`There is no ${countryConfig.executiveTitle} currently in office`);
  }
  if (govFormation.activeVoteId !== null) {
    throw badRequest("A no-confidence vote is already in progress");
  }

  const proposerOfficial = await electedOfficialsCollection(db).findOne({
    characterId: proposer._id,
    countryId,
    officeType: offices.lowerOfficeType,
  });
  if (!proposerOfficial) {
    throw forbidden(
      `You must be an elected ${countryConfig.legislature.lowerChamber.shortName} member to propose a no-confidence motion`
    );
  }

  // One-party-state guard: defence-in-depth on top of the route-level
  // assertConfidenceVoteMechanism check. Today, CN's
  // confidenceVoteMechanism is false so the route returns 400 before
  // reaching this command, but the gate protects future one-party
  // states that opt into confidence votes from non-ruling-party VONCs.
  const proposerPartySeqId = parseInt(proposerOfficial.party ?? "0", 10);
  const proposerParty = await politicalPartiesCollection(db).findOne({
    countryId,
    sequentialId: proposerPartySeqId,
  });
  // Runtime governmentType so a post-Stage-4 conversion immediately
  // changes the ruling-party VONC gate.
  const vonRuntime = await getCountryState(db, countryId);
  if (!canTriggerNoConfidence({ governmentType: vonRuntime.governmentType }, proposerParty)) {
    throw forbidden("Only the ruling party may move a vote of no confidence in this country.");
  }

  const currentTurn = (await getGameStateCore(db))?.currentTurn ?? 0;
  const lastVote = await getNoConfidenceVotesCollection(db)
    .find({ countryId })
    .sort({ turnProposed: -1 })
    .limit(1)
    .toArray();
  if (lastVote.length > 0) {
    const turnsElapsed = currentTurn - lastVote[0].turnProposed;
    if (turnsElapsed < NO_CONFIDENCE_COOLDOWN_TURNS) {
      const remaining = NO_CONFIDENCE_COOLDOWN_TURNS - turnsElapsed;
      throw badRequest(
        `Cannot propose another no-confidence motion for ${remaining} more turn${remaining === 1 ? "" : "s"}`
      );
    }
  }

  let targetPmName = govFormation.pmName ?? "Unknown";
  if (!govFormation.pmName && govFormation.pmCharacterId) {
    const pmChar = await charactersCollection<{ _id: ObjectId; name: string }>(db).findOne({
      _id: govFormation.pmCharacterId,
    });
    targetPmName = pmChar?.name ?? "Unknown";
  }

  const now = new Date(gameTime.effectiveNow);
  const closesAt = new Date(now.getTime() + PM_VOTE_DURATION_HOURS * 3_600_000);
  const voteDoc = {
    _id: new ObjectId(),
    countryId,
    proposedByCharacterId: proposer._id,
    proposedByName: proposer.name,
    targetPmCharacterId: govFormation.pmCharacterId,
    targetPmNppId: govFormation.pmNppId ?? null,
    targetPmName,
    votesFor: 0,
    votesAgainst: 0,
    votes: {} as Record<string, "aye" | "nay">,
    status: "active" as const,
    openedAt: now,
    closesAt,
    closesOnTurn: gameTime.currentTurn + PM_VOTE_DURATION_HOURS,
    closedAt: null,
    turnProposed: currentTurn,
    createdAt: now,
    updatedAt: now,
  };

  const voteResult = await getNoConfidenceVotesCollection(db).insertOne(voteDoc);
  const claimResult = await getGovernmentFormationsCollection(db).findOneAndUpdate(
    {
      _id: countryId,
      activeVoteId: null,
      status: "formed",
      pmCharacterId: govFormation.pmCharacterId ?? null,
      pmNppId: govFormation.pmNppId ?? null,
    },
    { $set: { activeVoteId: voteResult.insertedId, updatedAt: now } }
  );
  if (!claimResult) {
    await getNoConfidenceVotesCollection(db).deleteOne({ _id: voteResult.insertedId });
    throw badRequest("A no-confidence vote is already in progress");
  }

  await afterCommit(db, async () => {
    await notifyNoConfidenceParticipants(
      unboundDb(db),
      countryId,
      proposerUserId,
      proposer.name,
      govFormation.pmCharacterId,
      targetPmName,
      offices.lowerOfficeType,
      countryConfig.legislature.lowerChamber.shortName,
      countryConfig.executiveTitle
    );
    if (ObjectId.isValid(proposerUserId)) {
      try {
        const { awardAchievement } = await import("@/lib/achievements");
        await awardAchievement(new ObjectId(proposerUserId), "impeachment_filer", proposer._id);
      } catch {
        // Best-effort achievement hook.
      }
    }
  });

  return { success: true, voteId: voteResult.insertedId.toString() };
}

export async function castNoConfidenceVote(
  db: Db,
  countryId: CountryId,
  character: Pick<Character, "_id">,
  voteIdParam: string,
  vote: "aye" | "nay"
): Promise<{ success: true; votesFor: number; votesAgainst: number }> {
  getParliamentaryCountryConfig(countryId);
  const offices = await loadRuntimeCountryOffices(db, countryId);
  const countryConfig = offices.config;
  if (!ObjectId.isValid(voteIdParam)) {
    throw badRequest("Invalid vote ID format");
  }
  const voteId = new ObjectId(voteIdParam);

  const voteDoc = await getNoConfidenceVotesCollection(db).findOne({ _id: voteId, countryId });
  if (!voteDoc) {
    throw notFound("No-confidence vote not found");
  }
  if (voteDoc.status !== "active") {
    throw badRequest("This vote has already closed");
  }
  // closesAt is anchored to the game clock at write time, so the window check
  // must compare against gameTime.effectiveNow to stay consistent under drift.
  const noConfidenceGameTime = await getGameTime();
  if (isVoteClosed(voteDoc, noConfidenceGameTime.currentTurn, noConfidenceGameTime.effectiveNow)) {
    throw badRequest("The voting window has closed");
  }

  const voterOfficial = await electedOfficialsCollection(db).findOne({
    characterId: character._id,
    countryId,
    officeType: offices.lowerOfficeType,
  });
  if (!voterOfficial) {
    throw forbidden(
      `You must be an elected ${countryConfig.legislature.lowerChamber.name} member to vote on a no-confidence motion`
    );
  }

  const updateResult = await getNoConfidenceVotesCollection(db).updateOne(
    { _id: voteId, countryId, status: "active" },
    buildEmbeddedVoteTallyUpdate({
      voteField: "votes",
      voteKey: character._id.toString(),
      vote,
      tallyFieldByVote: { aye: "votesFor", nay: "votesAgainst" },
      updatedAt: new Date(),
      weight: voterOfficial.seatsHeld ?? 1,
    })
  );
  if (updateResult.matchedCount === 0) {
    throw badRequest("This vote has already closed");
  }

  await clearWhippedFromVote(db, "noConfidenceVotes", voteId, character._id);
  const updatedVote = await getNoConfidenceVotesCollection(db).findOne({ _id: voteId, countryId });

  return {
    success: true,
    votesFor: updatedVote?.votesFor ?? 0,
    votesAgainst: updatedVote?.votesAgainst ?? 0,
  };
}

export async function triggerPrimeMinisterSnapElection(
  db: Db,
  countryId: CountryId,
  character: Pick<Character, "_id" | "name">
): Promise<{
  success: true;
  message: string;
  snapElectionsUsed: number;
  snapElectionsRemaining: number;
}> {
  return withSessionDb(db, (tx) =>
    triggerPrimeMinisterSnapElectionInTransaction(tx, countryId, character)
  );
}

export async function previewPrimeMinisterSnapElection(
  db: Db,
  countryId: CountryId
): Promise<SnapElectionPreview> {
  try {
    return await previewSnapElection(db, countryId);
  } catch (error) {
    if (error instanceof SnapElectionError) {
      throw badRequest(error.message);
    }
    throw error;
  }
}

async function triggerPrimeMinisterSnapElectionInTransaction(
  db: Db,
  countryId: CountryId,
  character: Pick<Character, "_id" | "name">
): Promise<{
  success: true;
  message: string;
  snapElectionsUsed: number;
  snapElectionsRemaining: number;
  snapLegitimacy?: SnapElectionPreview["snapLegitimacy"];
}> {
  const gov = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  if (!gov || gov.status !== "formed") {
    throw badRequest("No government is currently formed");
  }
  if (!gov.pmCharacterId || gov.pmCharacterId.toString() !== character._id.toString()) {
    throw forbidden("Only the sitting PM can dissolve the lower house");
  }

  try {
    // Anchor spawned-election timestamps to the game clock so primary/general
    // phase boundaries land on the same clock readers compare against.
    const gameTime = await getGameTime();
    const result = await triggerSnapElection(db, countryId, gameTime.effectiveNow, {
      reason: "pm-trigger",
      actorName: character.name,
    });
    return {
      success: true,
      message: `Snap election triggered. ${result.electionsSpawned} elections spawned.`,
      snapElectionsUsed: result.snapElectionsUsed,
      snapElectionsRemaining: result.snapElectionsRemaining,
      ...(result.snapLegitimacy ? { snapLegitimacy: result.snapLegitimacy } : {}),
    };
  } catch (error) {
    if (error instanceof SnapElectionError) {
      throw badRequest(error.message);
    }
    throw error;
  }
}

async function notifyNoConfidenceParticipants(
  db: Db,
  countryId: CountryId,
  proposerUserId: string,
  proposerName: string,
  pmCharacterId: ObjectId | null,
  pmName: string,
  lowerChamberKey: string,
  lowerChamberShortName: string,
  executiveTitle: string
): Promise<void> {
  const [pmChar, allLowerMps] = await Promise.all([
    pmCharacterId
      ? charactersCollection(db).findOne({ _id: pmCharacterId })
      : Promise.resolve(null),
    electedOfficialsCollection(db)
      .find({ officeType: lowerChamberKey, countryId, isNPP: { $ne: true } })
      .toArray(),
  ]);

  if (pmChar?.userId) {
    await createNotification({
      userId: pmChar.userId,
      type: "system",
      title: "No-Confidence Motion Proposed",
      message: `${proposerName} has proposed a vote of no confidence against you. ${lowerChamberShortName} members will vote over the next ${PM_VOTE_DURATION_HOURS} hours.`,
    });
  }

  const notifiedUserIds = new Set<string>();
  if (pmChar?.userId) {
    notifiedUserIds.add(pmChar.userId.toString());
  }
  notifiedUserIds.add(proposerUserId);

  const mpCharacterIds = allLowerMps
    .filter((official) => official.characterId)
    .map((official) => official.characterId!);
  if (mpCharacterIds.length === 0) {
    return;
  }

  const mpCharacters = await charactersCollection(db)
    .find({ _id: { $in: mpCharacterIds } })
    .toArray();
  const notifications = mpCharacters
    .filter((character) => character.userId && !notifiedUserIds.has(character.userId.toString()))
    .map((character) => ({
      userId: character.userId!,
      type: "system" as const,
      title: "No-Confidence Vote Called",
      message: `${proposerName} has called a vote of no confidence against ${executiveTitle} ${pmName}. As a ${lowerChamberShortName} member, you may cast your vote.`,
    }));
  if (notifications.length > 0) {
    await Promise.all(notifications.map((notification) => createNotification(notification)));
  }
}
