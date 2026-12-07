/**
 * Player Council filing validates the frozen subject and current constitutional mandate.
 * materializeRussianCouncilPlayerFiling replaces only bounded automatic nominees,
 * inserts one player candidacy atomically and preserves profiles and financial accounts.
 */
import { ObjectId, type ClientSession, type Db } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import { type RussianCouncilOpeningRecord } from "./councilElectionOpening";
import { type RussianDumaResultRecord } from "./dumaElectionResult";
import { decideRussianCouncilFiling } from "./rules/councilFiling";
import { planRussianCouncilPlayerAdmission } from "./rules/councilPlayerAdmission";
import { loadRussianCouncilOpeningBinding } from "./councilOpeningBinding";
import { loadPendingRussianCouncilOwners } from "./pendingCouncilMandates";

type FilingCharacter = Pick<
  Character,
  "_id" | "countryId" | "homeState" | "party" | "currentOffice" | "federationPendingResidenceId"
>;
import { russianDumaBoundRoot } from "./dumaConvocationAuthority";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { russianCouncilElectionOpeningsCollection } from "@/lib/db/repositories/russianCouncilElectionOpenings";
import { russianDumaElectionResultsCollection } from "@/lib/db/repositories/russianDumaElectionResults";
export async function validateRussianCouncilPlayerFiling(input: {
  db: Db;
  election: Election;
  character: FilingCharacter;
  turn: number;
  registrationOrder: number;
  session?: ClientSession;
}) {
  const { db, election, character, turn, registrationOrder, session } = input;
  const reject = (reason: "unbound-mandate" | "invalid-ballot") => ({
    allowed: false as const,
    reason,
  });
  const binding = election.russianCouncilRound;
  if (!binding) return reject("unbound-mandate");
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    { session, projection: { preset: 1 } }
  );
  const country = await countryGameStatesCollection(db).findOne(
    { _id: "RU" },
    {
      session,
      projection: {
        ruSovietSuccessionSinceTurn: 1,
        ruFederalAssemblyMandateSinceTurn: 1,
        ruFirstCouncilElectionCohortId: 1,
        ruCouncilComposition: 1,
        ruFirstDumaElectionCohortId: 1,
        ruDumaConvocationCohortId: 1,
        ruFederalAssemblySinceTurn: 1,
      },
    }
  );
  if (!country || game?.preset !== "1991-default") return reject("unbound-mandate");
  const bound = await loadRussianCouncilOpeningBinding({
    db,
    session,
    country,
    cohortId: binding.cohortId,
    turn,
  });
  if (!bound) return reject("unbound-mandate");
  const { opening, rootCohortId } = bound;
  if (
    opening.mandateSinceTurn !== binding.mandateSinceTurn ||
    (!opening.generation &&
      (binding.rootCohortId != null ||
        binding.generation != null ||
        binding.predecessorElectionId != null)) ||
    (opening.generation &&
      (!binding.rootCohortId?.equals(rootCohortId) || binding.generation !== opening.generation))
  )
    return reject("unbound-mandate");
  const district = bound.ballots.find((row) => row.seatId === election.seatId);
  if (
    !district ||
    district.districtNumber !== binding.districtNumber ||
    district.registeredVoters !== binding.registeredVoters ||
    !district.id.equals(election._id) ||
    ("predecessorId" in district &&
      district.predecessorId !== binding.predecessorElectionId?.toHexString()) ||
    !["active", "upcoming"].includes(election.status)
  )
    return reject("invalid-ballot");
  const partySequence = Number(character.party);
  const party =
    Number.isSafeInteger(partySequence) &&
    partySequence > 0 &&
    String(partySequence) === character.party
      ? await politicalPartiesCollection(db).findOne(
          { countryId: "RU", sequentialId: partySequence, regimeStatus: { $ne: "banned" } },
          { session, projection: { countryId: 1, sequentialId: 1, regimeStatus: 1 } }
        )
      : null;
  const candidates = await electionCandidatesCollection(db)
    .find(
      {
        status: "active",
        $or: [{ electionId: election._id }, { characterId: character._id, isNPP: { $ne: true } }],
      },
      {
        session,
        projection: {
          electionId: 1,
          characterId: 1,
          nppId: 1,
          party: 1,
          isNPP: 1,
          boundedNpcNomineeId: 1,
          russianCouncilNomination: 1,
        },
      }
    )
    .toArray();
  const admission = planRussianCouncilPlayerAdmission({
    ownerId: character._id.toHexString(),
    party: character.party ?? "independent",
    candidates: candidates
      .filter((row) => row.electionId.equals(election._id))
      .map((row) => ({
        id: row._id.toHexString(),
        ownerId: (row.isNPP ? row.nppId : row.characterId)?.toHexString() ?? "",
        party: row.party,
        isNpc: row.isNPP === true,
        bounded:
          row.boundedNpcNomineeId?.equals(row._id) === true &&
          row.russianCouncilNomination !== undefined,
        registrationOrder: row.russianCouncilNomination?.registrationOrder ?? 0,
      })),
  });
  if (!admission.allowed) return admission;
  const dumaRoot = russianDumaBoundRoot(country);
  const dumaResults = dumaRoot
    ? await russianDumaElectionResultsCollection<RussianDumaResultRecord>(db)
        .find(
          {
            countryId: "RU",
            preset: "1991-default",
            mandateSinceTurn: binding.mandateSinceTurn,
            $or: [{ cohortId: dumaRoot }, { rootCohortId: dumaRoot }],
          },
          { session, projection: { result: 1, nominees: 1, seatedOnTurn: 1 } }
        )
        .toArray()
    : [];
  const owner = character._id.toHexString();
  const pendingDumaMandate = dumaResults.some(
    (row) =>
      row.seatedOnTurn === undefined &&
      (row.result.constituencyResults.some(
        (district) => district.winner?.ownerId === owner && !district.winner.isNpc
      ) ||
        row.nominees.some(
          (nominee) =>
            !nominee.isNpc &&
            nominee.ownerId.equals(character._id) &&
            (row.result.listAssignment?.seatsByNominee[nominee.candidateId.toHexString()] ?? 0) > 0
        ))
  );
  const councilOwners = await loadPendingRussianCouncilOwners({
    db,
    session,
    cohortId: rootCohortId,
    mandateSinceTurn: binding.mandateSinceTurn,
  });
  const decision = decideRussianCouncilFiling({
    preset: game?.preset ?? "",
    turn,
    registrationOrder,
    successionSinceTurn: country.ruSovietSuccessionSinceTurn,
    mandateSinceTurn: country.ruFederalAssemblyMandateSinceTurn,
    boundCohortId: country.ruFirstCouncilElectionCohortId?.toHexString(),
    election: {
      countryId: election.countryId ?? "",
      type: election.electionType,
      state: election.state,
      seatId: election.seatId ?? "",
      totalSeats: election.totalSeats ?? 0,
      primaryEndTurn: election.primaryEndTurn,
      cohortId: binding.cohortId.toHexString(),
      rootCohortId: binding.rootCohortId?.toHexString(),
      mandateSinceTurn: binding.mandateSinceTurn,
      districtNumber: binding.districtNumber,
    },
    character: {
      countryId: character.countryId ?? "",
      homeState: character.homeState,
      party: character.party ?? "independent",
      pendingRelocation: character.federationPendingResidenceId !== undefined,
      recognizedParty:
        !!party &&
        party.countryId === "RU" &&
        party.sequentialId === partySequence &&
        party.regimeStatus !== "banned",
      holdsOtherChamberMandate:
        character.currentOffice?.type === "dumaDeputy" || pendingDumaMandate,
      holdsCouncilMandate:
        character.currentOffice?.type === "federationCouncilMember" ||
        councilOwners.has(`player:${owner}`),
      hasOtherActiveCandidacy: candidates.some((row) => !row.electionId.equals(election._id)),
    },
    associationNominees: admission.associationNominees,
  });
  return decision.allowed ? { ...decision, withdrawIds: admission.withdrawIds } : decision;
}

export async function materializeRussianCouncilPlayerFiling(input: {
  db: Db;
  session: ClientSession;
  electionId: ObjectId;
  candidateId: ObjectId;
  candidate: Omit<ElectionCandidate, "_id">;
  turn: number;
  now: Date;
}) {
  const { db, session, electionId, candidateId, candidate, turn, now } = input;
  if (
    !session.inTransaction() ||
    !Number.isSafeInteger(turn) ||
    turn < 1 ||
    !Number.isFinite(now.getTime()) ||
    !candidate.characterId ||
    candidate.isNPP ||
    !candidate.electionId.equals(electionId)
  )
    throw new Error("Council player filing needs a transaction and one player identity");
  const election = await electionsCollection(db).findOne({ _id: electionId }, { session });
  const character = await charactersCollection(db).findOne(
    { _id: candidate.characterId },
    {
      session,
      projection: {
        countryId: 1,
        homeState: 1,
        party: 1,
        currentOffice: 1,
        federationPendingResidenceId: 1,
      },
    }
  );
  if (
    !election ||
    !character ||
    character.party !== candidate.party ||
    character.countryId !== candidate.countryId
  )
    return { allowed: false as const, reason: "unbound-mandate" as const };
  const decision = await validateRussianCouncilPlayerFiling({
    db,
    election,
    character,
    turn,
    registrationOrder: now.getTime(),
    session,
  });
  if (!decision.allowed) return decision;
  const tally = await electionVoteTalliesCollection(db).findOne(
    { electionId },
    { session, projection: { totalVotes: 1 } }
  );
  if (Object.values(tally?.totalVotes ?? {}).some((votes) => votes !== 0))
    return { allowed: false as const, reason: "filing-closed" as const };
  const binding = election.russianCouncilRound!;
  const guard = await countryGameStatesCollection(db).updateOne(
    {
      _id: "RU",
      ruFirstCouncilElectionCohortId: binding.rootCohortId ?? binding.cohortId,
      ruFederalAssemblyMandateSinceTurn: binding.mandateSinceTurn,
    },
    { $set: { ruFirstCouncilElectionCohortId: binding.rootCohortId ?? binding.cohortId } },
    { session }
  );
  if (guard.matchedCount !== 1) throw new Error("Council filing mandate changed during admission");
  if (decision.withdrawIds.length) {
    const withdrawn = await electionCandidatesCollection(db).updateMany(
      {
        _id: { $in: decision.withdrawIds.map((id) => new ObjectId(id)) },
        electionId,
        status: "active",
      },
      { $set: { status: "withdrawn", withdrawnAt: now } },
      { session }
    );
    if (withdrawn.modifiedCount !== decision.withdrawIds.length)
      throw new Error("Council association nominations changed during admission");
    const unset = Object.fromEntries(
      decision.withdrawIds.flatMap((id) =>
        ["primaryVotes", "totalVotes", "candidateNames", "candidateParties", "seatsEstimate"].map(
          (field) => [`${field}.${id}`, "" as const]
        )
      )
    );
    await electionVoteTalliesCollection(db).updateOne(
      { electionId },
      { $unset: unset, $set: { updatedAt: now } },
      { session }
    );
  }
  await electionCandidatesCollection(db).insertOne(
    { ...candidate, _id: candidateId, russianCouncilNomination: decision.nomination },
    { session }
  );
  await campaignsCollection(db).updateOne(
    { electionId, candidateId: candidate.characterId, status: { $ne: "archived" } },
    { $set: { party: candidate.party, updatedAt: now } },
    { session }
  );
  const receipt = await russianCouncilElectionOpeningsCollection<RussianCouncilOpeningRecord>(
    db
  ).updateOne(
    { cohortId: binding.cohortId, mandateSinceTurn: binding.mandateSinceTurn },
    { $inc: { playerFilings: 1 } },
    { session }
  );
  if (receipt.matchedCount !== 1)
    throw new Error("Council opening receipt changed during admission");
  return { allowed: true as const, insertedId: candidateId };
}

export async function registerRussianCouncilPlayerCandidate(
  input: Omit<
    Parameters<typeof materializeRussianCouncilPlayerFiling>[0],
    "session" | "candidateId"
  >
) {
  const candidateId = new ObjectId();
  return runRequiredTransaction(
    (session) => materializeRussianCouncilPlayerFiling({ ...input, session, candidateId }),
    { client: input.db.client }
  );
}
