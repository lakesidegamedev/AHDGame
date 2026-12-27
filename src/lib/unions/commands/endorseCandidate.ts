import { ObjectId, type Db, type Document } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { UnionCandidateEndorsement } from "@/lib/db/types/union";
import { afterCommit } from "@/lib/db/sessionDb";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { unionEndorsementsCollection } from "@/lib/db/repositories/unionEndorsements";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { createSystemNewsPost } from "@/lib/news";
import { BASE_APPROVAL } from "@/lib/unions/unionDues";
import {
  UNION_ENDORSEMENT_COOLDOWN_TURNS,
  computeUnionMembershipStrength,
  scoreUnionCandidateEndorsement,
  type UnionEndorsementScore,
} from "@/lib/unions/rules/candidateEndorsements";
import { rejectIfTurnProcessing, resolveOwnedUnion } from "./unionActions";

export interface EndorseCandidateInput {
  electionId: string;
  candidateId: string;
}

export interface EndorseCandidateSuccess {
  ok: true;
  endorsement: {
    id: string;
    unionId: string;
    unionName: string;
    electionId: string;
    candidateId: string;
    candidateName: string;
    membershipStrength: number;
    effectDelta: number;
    effectPct: number;
    isBackfire: boolean;
    unionApprovalPenalty: number;
    summary: string;
  };
  score: UnionEndorsementScore;
}

/**
 * Formally endorse an active election candidate on behalf of a player-led union.
 *
 * Enforces:
 * - Union leadership & non-suspended status
 * - Active/upcoming election in the union's country
 * - One endorsement per union per election
 * - Cooldown between endorsements across races
 * - Realistic ideological mismatch backfire penalty on support + union approval
 */
export async function endorseElectionCandidate(
  db: Db,
  character: Character,
  unionId: string,
  input: EndorseCandidateInput
): Promise<EndorseCandidateSuccess | { ok: false; status: number; error: string }> {
  const blocked = await rejectIfTurnProcessing(db);
  if (blocked && !blocked.ok) return blocked;

  const owned = await resolveOwnedUnion(db, character, unionId);
  if (!owned.ok) return owned;
  const { union } = owned;

  if (!ObjectId.isValid(input.electionId) || !ObjectId.isValid(input.candidateId)) {
    return { ok: false, status: 400, error: "Invalid election or candidate id." };
  }
  const electionOid = new ObjectId(input.electionId);
  const candidateOid = new ObjectId(input.candidateId);

  const [election, candidate, gameState, existingInRace, latestEndorsement, sectors] =
    await Promise.all([
      electionsCollection(db).findOne(
        { _id: electionOid },
        { projection: { _id: 1, countryId: 1, status: 1, electionType: 1, state: 1 } }
      ),
      electionCandidatesCollection(db).findOne(
        { _id: candidateOid, electionId: electionOid, status: "active" },
        {
          projection: {
            _id: 1,
            electionId: 1,
            characterId: 1,
            nppId: 1,
            characterName: 1,
            party: 1,
          },
        }
      ),
      gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
      unionEndorsementsCollection<UnionCandidateEndorsement>(db).findOne({
        kind: "candidate",
        unionId: union._id,
        electionId: electionOid,
      }),
      unionEndorsementsCollection<UnionCandidateEndorsement>(db)
        .find({ kind: "candidate", unionId: union._id })
        .sort({ endorsedTurn: -1 })
        .limit(1)
        .toArray(),
      corporateSectorsCollection(db)
        .find(
          { representingUnionId: union._id, countryId: union.countryId },
          { projection: { workers: 1, unionization: 1 } }
        )
        .toArray(),
    ]);

  if (!election) {
    return { ok: false, status: 404, error: "Election not found." };
  }
  if ((election.countryId ?? "US") !== union.countryId) {
    return {
      ok: false,
      status: 403,
      error: "A union can only endorse candidates running in its own country.",
    };
  }
  if (election.status !== "active" && election.status !== "upcoming") {
    return {
      ok: false,
      status: 400,
      error: "Endorsements can only be issued for active or upcoming elections.",
    };
  }
  if (!candidate) {
    return { ok: false, status: 404, error: "Active candidate not found in this election." };
  }
  if (existingInRace) {
    return {
      ok: false,
      status: 409,
      error: "This union has already endorsed a candidate in this election.",
    };
  }

  const currentTurn = gameState?.currentTurn ?? 0;
  const prevEndorsement = latestEndorsement[0];
  if (
    prevEndorsement &&
    typeof prevEndorsement.endorsedTurn === "number" &&
    currentTurn - prevEndorsement.endorsedTurn < UNION_ENDORSEMENT_COOLDOWN_TURNS
  ) {
    const turnsRemaining =
      UNION_ENDORSEMENT_COOLDOWN_TURNS - (currentTurn - prevEndorsement.endorsedTurn);
    return {
      ok: false,
      status: 400,
      error: `Union endorsement cooldown active (${turnsRemaining} turn${turnsRemaining === 1 ? "" : "s"} remaining).`,
    };
  }

  // Resolve candidate economic stance and display name
  let candidateEconomicPosition = 0;
  let candidateName = candidate.characterName ?? "Candidate";
  if (candidate.characterId) {
    const candChar = await charactersCollection(db).findOne(
      { _id: candidate.characterId },
      { projection: { name: 1, policies: 1 } }
    );
    if (candChar?.name) candidateName = candChar.name;
    if (typeof candChar?.policies?.economic === "number") {
      candidateEconomicPosition = candChar.policies.economic;
    }
  } else if (candidate.nppId) {
    const candNpp = await nppsCollection(db).findOne(
      { _id: candidate.nppId },
      { projection: { name: 1, policies: 1 } }
    );
    if (candNpp?.name) candidateName = candNpp.name;
    if (typeof candNpp?.policies?.economic === "number") {
      candidateEconomicPosition = candNpp.policies.economic;
    }
  }

  const totalWorkers = sectors.reduce((sum, s) => sum + Math.max(0, s.workers ?? 0), 0);
  const avgUnionization =
    totalWorkers > 0
      ? sectors.reduce((sum, s) => sum + Math.max(0, s.workers ?? 0) * (s.unionization ?? 0), 0) /
        totalWorkers
      : sectors.length > 0
        ? sectors.reduce((sum, s) => sum + (s.unionization ?? 0), 0) / sectors.length
        : 20;
  const membershipStrength = computeUnionMembershipStrength({
    totalWorkers,
    avgUnionization,
    unionStrength: union.strength ?? 0,
  });
  const unionApproval = union.approval ?? BASE_APPROVAL;

  const score = scoreUnionCandidateEndorsement({
    membershipStrength,
    unionApproval,
    candidateEconomicPosition,
  });

  const now = new Date();
  const doc: UnionCandidateEndorsement = {
    _id: new ObjectId(),
    kind: "candidate",
    unionId: union._id,
    unionName: union.name,
    countryId: union.countryId,
    sectorType: union.sectorType,
    electionId: electionOid,
    candidateId: candidateOid,
    candidateName,
    candidatePartyId: String(candidate.party ?? ""),
    membershipStrength,
    candidateEconomicPosition,
    effectDelta: score.effectDelta,
    isBackfire: score.isBackfire,
    endorsedTurn: currentTurn,
    createdAt: now,
    updatedAt: now,
  };

  const cooldownCutoff = currentTurn - UNION_ENDORSEMENT_COOLDOWN_TURNS;
  const cooldownClaim = await unionsCollection(db).updateOne(
    {
      _id: union._id,
      $or: [
        { lastCandidateEndorsementTurn: { $exists: false } },
        { lastCandidateEndorsementTurn: null },
        { lastCandidateEndorsementTurn: { $lte: cooldownCutoff } },
      ],
    },
    { $set: { lastCandidateEndorsementTurn: currentTurn, updatedAt: now } }
  );
  if (cooldownClaim.matchedCount !== 1) {
    return {
      ok: false,
      status: 409,
      error: "Union endorsement cooldown active. Please wait before issuing another endorsement.",
    };
  }

  const existingEndorsement = await unionEndorsementsCollection<Document>(db).findOneAndUpdate(
    { kind: "candidate", unionId: union._id, electionId: electionOid },
    { $setOnInsert: doc },
    { upsert: true, returnDocument: "before" }
  );
  if (existingEndorsement) {
    await unionsCollection(db).updateOne(
      { _id: union._id, lastCandidateEndorsementTurn: currentTurn },
      { $unset: { lastCandidateEndorsementTurn: "" } }
    );
    return {
      ok: false,
      status: 409,
      error: "This union has already endorsed a candidate in this election.",
    };
  }

  if (score.isBackfire && score.unionApprovalPenalty > 0) {
    const nextApproval = Math.max(
      0,
      Math.round((unionApproval - score.unionApprovalPenalty) * 10) / 10
    );
    await unionsCollection(db).updateOne(
      { _id: union._id },
      { $set: { approval: nextApproval, updatedAt: now } }
    );
  }

  const headline = score.isBackfire
    ? `${union.name} endorsed ${candidateName}, sparking rank-and-file backlash over ideological mismatch.`
    : `${union.name} formally endorsed ${candidateName}, mobilizing union workers across the race.`;
  await afterCommit(db, () => createSystemNewsPost(headline, "election")).catch(() => {});

  return {
    ok: true,
    endorsement: {
      id: doc._id.toString(),
      unionId: union._id.toString(),
      unionName: union.name,
      electionId: electionOid.toString(),
      candidateId: candidateOid.toString(),
      candidateName,
      membershipStrength,
      effectDelta: score.effectDelta,
      effectPct: score.effectPct,
      isBackfire: score.isBackfire,
      unionApprovalPenalty: score.unionApprovalPenalty,
      summary: score.summary,
    },
    score,
  };
}
