import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { ObjectId, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { NPPInfluenceAttempt, InfluenceOutcome } from "@/lib/db/types/nppInfluence";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { Election } from "@/lib/db/types/election";
import { rollInfluence } from "./calculator";
import {
  calculatePartyInfluenceChance,
  getPartyOutcomeMessage,
  type PartyInfluenceCalculation,
} from "./partyExecutorCalculations";
import {
  validateStatePartyInfluence,
  validateNationalPartyInfluence,
  getStatesWithoutPlayers,
} from "./partyExecutorValidation";
import { applyPartyInfluenceEffects } from "./partyExecutorEffects";
import type { ExecutePartyInfluenceInput } from "./partyExecutorTypes";
import { calculateRelocationCapacity, calculateRelocationRequestCost } from "@/lib/npp/recruitment";
import { getPartyFrontier, isInFrontier } from "@/lib/parties/partyFrontier";
import { withPartyTerritoryMutation } from "@/lib/parties/territoryMutation";
import {
  NPP_MANAGEMENT_AP_COST,
  nppActionPointCap,
  nppManagementFundCost,
  nppTreasuryCurrency,
} from "@/lib/npp/actionPoints";
import { resolvePartyTier } from "@/lib/parties/partyTier";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { isElectionEnded } from "@/lib/elections/phases";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { nppInfluenceAttemptsCollection } from "@/lib/db/repositories/nppInfluenceAttempts";

export type { PartyInfluenceCalculation } from "./partyExecutorCalculations";
export type { ExecutePartyInfluenceInput } from "./partyExecutorTypes";

export interface ExecutePartyInfluenceResult {
  success: boolean;
  outcome: InfluenceOutcome;
  message: string;
  calculation: PartyInfluenceCalculation;
  roll: number;
  error?: string;
}

export { validateStatePartyInfluence, validateNationalPartyInfluence, getStatesWithoutPlayers };

function qualifiesForStateLeadershipBonus(
  influenceType: ExecutePartyInfluenceInput["influenceType"]
) {
  return influenceType === "boost_loyalty" || influenceType === "reduce_stubbornness";
}

const STATE_PARTY_INFLUENCE_HIDDEN_BONUS = 3;

async function findPartyForInfluence(
  db: Db,
  input: ExecutePartyInfluenceInput
): Promise<PoliticalParty | null> {
  const parsedPartyId = Number.parseInt(input.partyId, 10);
  if (input.partyObjectId) {
    return politicalPartiesCollection(db).findOne({ _id: input.partyObjectId });
  }
  if (!Number.isNaN(parsedPartyId) && input.countryId) {
    return politicalPartiesCollection(db).findOne({
      countryId: input.countryId,
      sequentialId: parsedPartyId,
    });
  }
  return null;
}

async function getNationalRelocationTargetCost(
  db: Db,
  partyId: string,
  countryId: CountryId,
  targetStateId: string | undefined
): Promise<
  | { ok: true; cost: { actions: number; funds: number }; targetState: State }
  | { ok: false; error: string }
> {
  if (!targetStateId) {
    return { ok: false, error: "Select a target state for this relocation request." };
  }

  const targetState = await statesCollection(db).findOne({ _id: targetStateId, countryId });
  if (!targetState) {
    return { ok: false, error: "Target state not found in this country." };
  }

  const countryStates = await statesCollection(db)
    .find({ countryId }, { projection: { _id: 1 } })
    .toArray();
  const countryStateIds = countryStates.map((state) => state._id);
  const partyNpps = await nppsCollection(db)
    .find({
      party: partyId,
      retiredAt: null,
      homeState: { $in: countryStateIds },
    })
    .project<{ homeState: string }>({ homeState: 1 })
    .toArray();

  const partyNPPCount = partyNpps.length;
  const targetStateNPPCount = partyNpps.filter((npp) => npp.homeState === targetStateId).length;

  return {
    ok: true,
    targetState,
    cost: calculateRelocationRequestCost(targetStateNPPCount, partyNPPCount),
  };
}

async function executeStatePartyInfluenceCore(
  input: ExecutePartyInfluenceInput,
  db: Db,
  roll: number,
  randomSample: number
): Promise<ExecutePartyInfluenceResult> {
  if (!input.stateId) {
    return {
      success: false,
      outcome: "failure",
      message: "State ID is required for state party influence",
      calculation: {} as PartyInfluenceCalculation,
      roll: 0,
      error: "State ID is required",
    };
  }

  const statePartyKey = `${input.stateId}_${input.partyId}`;
  const statePartyOrg = await statePartyOrgCollection(db).findOne({ _id: statePartyKey });
  const npp = await nppsCollection(db).findOne({ _id: input.nppId });
  const party = await findPartyForInfluence(db, input);

  if (!statePartyOrg || !npp || !party) {
    return {
      success: false,
      outcome: "failure",
      message: !statePartyOrg
        ? "State party organization not found"
        : !npp
          ? "NPP not found"
          : "Party not found",
      calculation: {} as PartyInfluenceCalculation,
      roll: 0,
      error: !statePartyOrg
        ? "State party organization not found"
        : !npp
          ? "NPP not found"
          : "Party not found",
    };
  }

  const validation = await validateStatePartyInfluence(
    statePartyOrg,
    npp,
    input.influenceType,
    input.fundAmount,
    input.actorCharacterId,
    input.context,
    db
  );

  if (!validation.valid) {
    return {
      success: false,
      outcome: "failure",
      message: validation.error || "Validation failed",
      calculation: {} as PartyInfluenceCalculation,
      roll: 0,
      error: validation.error,
    };
  }

  const electionRequest =
    input.influenceType === "endorse_candidate" || input.influenceType === "oppose_candidate";
  let positionCandidate: import("@/lib/db/types").ElectionCandidate | null = null;
  if (electionRequest) {
    const actorFence = await charactersCollection(db).updateOne(
      {
        _id: input.actorCharacterId,
        ...(party.countryId === COUNTRY_CONFIGS.US.id
          ? {
              $or: [
                { countryId: party.countryId },
                { countryId: { $exists: false } },
                { countryId: { $type: "null" as const } },
              ],
            }
          : { countryId: party.countryId }),
        homeState: input.stateId,
        party: input.partyId,
      },
      { $inc: { partyPositionRevision: 1 } }
    );
    if (!actorFence.matchedCount)
      return {
        success: false,
        outcome: "failure",
        message: "The state officer is no longer eligible.",
        calculation: {} as PartyInfluenceCalculation,
        roll,
        error: "The state officer is no longer eligible.",
      };
    const electionId = new ObjectId(input.context.electionId!);
    const candidateId = new ObjectId(input.context.candidateId!);
    const electionFence = await electionsCollection(db).updateOne(
      {
        _id: electionId,
        countryId: party.countryId,
        state: { $in: [input.stateId!, party.countryId] },
        status: "active",
        resolving: { $ne: true },
      },
      { $inc: { partyPositionRevision: 1 } }
    );
    const candidateFence = await electionCandidatesCollection(db).updateOne(
      { _id: candidateId, electionId, status: "active" },
      { $inc: { partyPositionRevision: 1 } }
    );
    if (!electionFence.matchedCount || !candidateFence.matchedCount)
      return {
        success: false,
        outcome: "failure",
        message: "The election or candidate changed.",
        calculation: {} as PartyInfluenceCalculation,
        roll,
        error: "The election or candidate changed.",
      };
    positionCandidate = await electionCandidatesCollection(db).findOne({
      _id: candidateId,
      electionId,
      status: "active",
    });
    if (!positionCandidate) throw new Error("Election candidate changed");
  }
  const gameState = await gameStateCollection(db).findOne({ _id: "current" });
  const currentTurn = gameState?.currentTurn ?? 0;
  if (electionRequest) {
    const election = await electionsCollection(db).findOne({
      _id: new ObjectId(input.context.electionId!),
    });
    const effectiveNow = gameState?.pausedAt ?? gameState?.lastTurnProcessed ?? new Date();
    const closed = election && isElectionEnded(election, currentTurn, { effectiveNow });
    if (!election || closed)
      return {
        success: false,
        outcome: "failure",
        message: "This election has closed.",
        calculation: {} as PartyInfluenceCalculation,
        roll,
        error: "This election has closed.",
      };
  }
  const stateLeadershipBonus =
    qualifiesForStateLeadershipBonus(input.influenceType) &&
    (statePartyOrg.chairId?.equals(input.actorCharacterId) ||
      statePartyOrg.viceChairId?.equals(input.actorCharacterId))
      ? STATE_PARTY_INFLUENCE_HIDDEN_BONUS
      : 0;
  // Fund lever retired — NPP work no longer spends treasury, so no fund bonus.
  const calculation = calculatePartyInfluenceChance(
    npp,
    input.partyId,
    statePartyOrg.organization,
    0,
    stateLeadershipBonus
  );
  // NPP Management actions always succeed (this executor only ever serves the
  // route-restricted state management set). The roll is still computed for the
  // attempt record's calculation block.
  const outcome: InfluenceOutcome =
    electionRequest && roll > calculation.finalChance ? "failure" : "success";

  // NPP Management spends a flat 1 AP plus a fixed per-action treasury cost.
  const totalActionCost = NPP_MANAGEMENT_AP_COST;
  const totalFundCost = nppManagementFundCost(
    input.influenceType,
    nppTreasuryCurrency(party.countryId)
  );
  const now = new Date();

  // Heal legacy rows whose AP pool was never initialized (e.g. a paused / never-
  // regenerated game) to the full tier cap, so the atomic `$gte` debit can match.
  // Guarded by `$exists:false` → idempotent under concurrent spends.
  if (statePartyOrg.nppActionPoints == null) {
    const apCap = nppActionPointCap("state", resolvePartyTier(party));
    await statePartyOrgCollection(db).updateOne(
      { _id: statePartyKey, nppActionPoints: { $exists: false } },
      { $set: { nppActionPoints: apCap } }
    );
    statePartyOrg.nppActionPoints = apCap;
  }

  const resourceDebit = await statePartyOrgCollection(db).updateOne(
    {
      _id: statePartyKey,
      ...(electionRequest
        ? { $or: [{ chairId: input.actorCharacterId }, { viceChairId: input.actorCharacterId }] }
        : {}),
      nppActionPoints: { $gte: totalActionCost },
      treasury: { $gte: totalFundCost },
    },
    {
      $inc: { nppActionPoints: -totalActionCost, treasury: -totalFundCost },
      $set: { updatedAt: now },
    }
  );

  if (resourceDebit.matchedCount === 0) {
    return {
      success: false,
      outcome: "failure",
      message: "Insufficient state party resources",
      calculation,
      roll,
      error: "Insufficient state party resources",
    };
  }

  const targetMarked = await nppsCollection(db).updateOne(
    { _id: npp._id },
    {
      $set: {
        "influenceState.lastInfluencedTurn": currentTurn,
        updatedAt: now,
      },
      $inc: { "influenceState.totalTimesInfluenced": 1 },
    }
  );
  if (targetMarked.matchedCount !== 1)
    throw new Error("Influence target changed; no party resources were spent");

  const effectResult =
    outcome === "success"
      ? await applyPartyInfluenceEffects(input, npp, party, db, randomSample)
      : {};

  if (
    input.influenceType === "withdraw_election" &&
    outcome === "success" &&
    effectResult.withdrawApplied === false
  ) {
    const failOutcome: InfluenceOutcome = "failure";
    const failMsg =
      "The NPP could not be withdrawn (no active candidacy matched). Your party was not charged.";
    const failMessage = getPartyOutcomeMessage(
      failOutcome,
      npp.name,
      input.influenceType,
      party.name
    );

    const failAttempt: NPPInfluenceAttempt = {
      _id: new ObjectId(),
      characterId: input.actorCharacterId,
      nppId: npp._id,
      influenceType: input.influenceType,
      actionCost: totalActionCost,
      fundCost: totalFundCost,
      context: {
        electionId: input.context.electionId ? new ObjectId(input.context.electionId) : undefined,
        candidateId: input.context.candidateId
          ? new ObjectId(input.context.candidateId)
          : undefined,
        targetStateId: input.context.targetStateId,
      },
      calculation: {
        baseChance: calculation.baseChance,
        stubbornnessPenalty: calculation.stubbornnessPenalty,
        partyBonus: calculation.partyBonus,
        politicalInfluenceBonus: 0,
        favorabilityBonus: 0,
        fundBonus: calculation.fundBonus,
        relationshipBonus: calculation.organizationBonus,
        finalChance: calculation.finalChance,
        roll,
      },
      outcome: failOutcome,
      resultMessage: failMessage,
      turn: currentTurn,
      partyInfluence: { type: "state", partyId: input.partyId, stateId: input.stateId! },
      createdAt: now,
    };
    await nppInfluenceAttemptsCollection(db).insertOne(failAttempt);

    return {
      success: false,
      outcome: failOutcome,
      message: failMsg,
      calculation,
      roll,
      error: failMsg,
    };
  }

  const statChange = effectResult.statChange;
  const message =
    effectResult.messageOverride ??
    getPartyOutcomeMessage(outcome, npp.name, input.influenceType, party.name, statChange);

  const attemptRecord: NPPInfluenceAttempt = {
    _id: new ObjectId(),
    characterId: input.actorCharacterId,
    nppId: npp._id,
    influenceType: input.influenceType,
    actionCost: totalActionCost,
    fundCost: totalFundCost,
    context: {
      electionId: input.context.electionId ? new ObjectId(input.context.electionId) : undefined,
      candidateId: input.context.candidateId ? new ObjectId(input.context.candidateId) : undefined,
      targetStateId: input.context.targetStateId,
    },
    calculation: {
      baseChance: calculation.baseChance,
      stubbornnessPenalty: calculation.stubbornnessPenalty,
      partyBonus: calculation.partyBonus,
      politicalInfluenceBonus: 0,
      favorabilityBonus: 0,
      fundBonus: calculation.fundBonus,
      relationshipBonus: calculation.organizationBonus,
      finalChance: calculation.finalChance,
      roll,
    },
    outcome,
    resultMessage: message,
    turn: currentTurn,
    partyInfluence: { type: "state", partyId: input.partyId, stateId: input.stateId! },
    ...(outcome === "success" && positionCandidate
      ? {
          publicElectionPosition: {
            electionId: positionCandidate.electionId,
            candidateId: positionCandidate._id,
            candidateName: positionCandidate.characterName,
            nppName: npp.name,
            stance:
              input.influenceType === "endorse_candidate"
                ? ("support" as const)
                : ("oppose" as const),
          },
        }
      : {}),
    createdAt: now,
  };

  await nppInfluenceAttemptsCollection(db).insertOne(attemptRecord);
  return { success: outcome === "success", outcome, message, calculation, roll };
}

async function executeNationalPartyInfluenceCore(
  input: ExecutePartyInfluenceInput,
  db: Db,
  roll: number,
  randomSample: number
): Promise<ExecutePartyInfluenceResult> {
  const party = await findPartyForInfluence(db, input);
  const npp = await nppsCollection(db).findOne({ _id: input.nppId });

  if (!party || !npp) {
    return {
      success: false,
      outcome: "failure",
      message: !party ? "Party not found" : "NPP not found",
      calculation: {} as PartyInfluenceCalculation,
      roll: 0,
      error: !party ? "Party not found" : "NPP not found",
    };
  }

  const validation = await validateNationalPartyInfluence(
    party,
    npp,
    input.influenceType,
    input.fundAmount,
    input.actorCharacterId,
    input.context,
    db
  );

  if (!validation.valid) {
    return {
      success: false,
      outcome: "failure",
      message: validation.error || "Validation failed",
      calculation: {} as PartyInfluenceCalculation,
      roll: 0,
      error: validation.error,
    };
  }

  const gameState = await gameStateCollection(db).findOne({ _id: "current" });
  const currentTurn = gameState?.currentTurn ?? 0;
  const statePartyKey = `${npp.homeState}_${input.partyId}`;
  const statePartyOrg = await statePartyOrgCollection(db).findOne({ _id: statePartyKey });
  const organizationLevel = statePartyOrg?.organization || 50;
  // Fund lever retired — NPP work no longer spends treasury, so no fund bonus.
  const calculation = calculatePartyInfluenceChance(npp, input.partyId, organizationLevel, 0);

  // NPP Management actions always succeed (this executor only ever serves the
  // route-restricted national management set). The roll is still computed for
  // the attempt record's calculation block.
  const outcome: InfluenceOutcome = "success";
  // NPP Management spends a flat 1 AP plus a fixed per-action treasury cost.
  // Relocation still validates its target eligibility; its treasury cost is 0.
  const totalActionCost = NPP_MANAGEMENT_AP_COST;
  const totalFundCost = nppManagementFundCost(
    input.influenceType,
    nppTreasuryCurrency(party.countryId)
  );
  if (input.influenceType === "relocate_state") {
    const moveTarget = await getNationalRelocationTargetCost(
      db,
      input.partyId,
      party.countryId,
      input.context.targetStateId
    );
    if (!moveTarget.ok) {
      return {
        success: false,
        outcome: "failure",
        message: moveTarget.error,
        calculation,
        roll,
        error: moveTarget.error,
      };
    }
  }
  const now = new Date();

  // Heal legacy rows whose AP pool was never initialized (e.g. a paused / never-
  // regenerated game) to the full tier cap, so the atomic `$gte` debit can match.
  if (party.nppActionPoints == null) {
    const apCap = nppActionPointCap("national", resolvePartyTier(party));
    await politicalPartiesCollection(db).updateOne(
      { _id: party._id, nppActionPoints: { $exists: false } },
      { $set: { nppActionPoints: apCap } }
    );
    party.nppActionPoints = apCap;
  }

  const resourceDebit = await politicalPartiesCollection(db).updateOne(
    {
      _id: party._id,
      nppActionPoints: { $gte: totalActionCost },
      treasury: { $gte: totalFundCost },
    },
    {
      $inc: { nppActionPoints: -totalActionCost, treasury: -totalFundCost },
      $set: { updatedAt: now },
    }
  );

  if (resourceDebit.matchedCount === 0) {
    return {
      success: false,
      outcome: "failure",
      message: "Insufficient party resources",
      calculation,
      roll,
      error: "Insufficient party resources",
    };
  }

  const targetMarked = await nppsCollection(db).updateOne(
    { _id: npp._id },
    {
      $set: {
        "influenceState.lastInfluencedTurn": currentTurn,
        updatedAt: now,
      },
      $inc: { "influenceState.totalTimesInfluenced": 1 },
    }
  );
  if (targetMarked.matchedCount !== 1)
    throw new Error("Influence target changed; no party resources were spent");

  let effectResult: Awaited<ReturnType<typeof applyPartyInfluenceEffects>> = {};
  if (outcome === "success") {
    effectResult = await applyPartyInfluenceEffects(input, npp, party, db, randomSample);
    if (input.influenceType === "withdraw_election" && effectResult.withdrawApplied === false) {
      const failOutcome: InfluenceOutcome = "failure";
      const failMsg =
        "The NPP could not be withdrawn (no active candidacy matched). Your party was not charged.";
      const failMessage = getPartyOutcomeMessage(
        failOutcome,
        npp.name,
        input.influenceType,
        party.name
      );

      const failAttempt: NPPInfluenceAttempt = {
        _id: new ObjectId(),
        characterId: input.actorCharacterId,
        nppId: npp._id,
        influenceType: input.influenceType,
        actionCost: totalActionCost,
        fundCost: totalFundCost,
        context: {
          electionId: input.context.electionId ? new ObjectId(input.context.electionId) : undefined,
          candidateId: input.context.candidateId
            ? new ObjectId(input.context.candidateId)
            : undefined,
          targetStateId: input.context.targetStateId,
        },
        calculation: {
          baseChance: calculation.baseChance,
          stubbornnessPenalty: calculation.stubbornnessPenalty,
          partyBonus: calculation.partyBonus,
          politicalInfluenceBonus: 0,
          favorabilityBonus: 0,
          fundBonus: calculation.fundBonus,
          relationshipBonus: calculation.organizationBonus,
          finalChance: calculation.finalChance,
          roll,
        },
        outcome: failOutcome,
        resultMessage: failMessage,
        turn: currentTurn,
        partyInfluence: { type: "national", partyId: input.partyId, stateId: npp.homeState },
        createdAt: now,
      };
      await nppInfluenceAttemptsCollection(db).insertOne(failAttempt);

      return {
        success: false,
        outcome: failOutcome,
        message: failMsg,
        calculation,
        roll,
        error: failMsg,
      };
    }
  }

  const statChange = effectResult.statChange;
  const message =
    effectResult.messageOverride ??
    getPartyOutcomeMessage(outcome, npp.name, input.influenceType, party.name, statChange);

  const attemptRecord: NPPInfluenceAttempt = {
    _id: new ObjectId(),
    characterId: input.actorCharacterId,
    nppId: npp._id,
    influenceType: input.influenceType,
    actionCost: totalActionCost,
    fundCost: totalFundCost,
    context: {
      electionId: input.context.electionId ? new ObjectId(input.context.electionId) : undefined,
      candidateId: input.context.candidateId ? new ObjectId(input.context.candidateId) : undefined,
      targetStateId: input.context.targetStateId,
    },
    calculation: {
      baseChance: calculation.baseChance,
      stubbornnessPenalty: calculation.stubbornnessPenalty,
      partyBonus: calculation.partyBonus,
      politicalInfluenceBonus: 0,
      favorabilityBonus: 0,
      fundBonus: calculation.fundBonus,
      relationshipBonus: calculation.organizationBonus,
      finalChance: calculation.finalChance,
      roll,
    },
    outcome,
    resultMessage: message,
    turn: currentTurn,
    partyInfluence: { type: "national", partyId: input.partyId, stateId: npp.homeState },
    createdAt: now,
  };

  await nppInfluenceAttemptsCollection(db).insertOne(attemptRecord);
  return { success: outcome === "success", outcome, message, calculation, roll };
}

async function executePartyInfluenceAtomically(
  input: ExecutePartyInfluenceInput,
  scope: "state" | "national"
): Promise<ExecutePartyInfluenceResult> {
  const db = await getDb();
  const roll = rollInfluence(),
    randomSample = Math.random();
  const wrapped = await withAtomicResult(db, async (db) => {
    const refusal = await fenceEconomicTurn(db);
    if (refusal)
      return {
        ok: false,
        result: {
          success: false,
          outcome: "failure" as const,
          message: refusal.error,
          error: refusal.error,
          calculation: {} as PartyInfluenceCalculation,
          roll: 0,
        },
      };
    const run = () =>
      scope === "state"
        ? executeStatePartyInfluenceCore(input, db, roll, randomSample)
        : executeNationalPartyInfluenceCore(input, db, roll, randomSample);
    const party =
      scope === "national" && input.influenceType === "relocate_state"
        ? await findPartyForInfluence(db, input)
        : null;
    const result = party
      ? await withPartyTerritoryMutation(
          db,
          [{ countryId: party.countryId, partyId: String(party.sequentialId) }],
          run
        )
      : await run();
    const recordedRefusal =
      scope === "state" &&
      (input.influenceType === "endorse_candidate" || input.influenceType === "oppose_candidate") &&
      result.outcome === "failure" &&
      !result.error;
    return { ok: result.success || recordedRefusal, result };
  });
  return wrapped.result;
}

export async function executeStatePartyInfluence(
  input: ExecutePartyInfluenceInput
): Promise<ExecutePartyInfluenceResult> {
  return executePartyInfluenceAtomically(input, "state");
}

export async function executeNationalPartyInfluence(
  input: ExecutePartyInfluenceInput
): Promise<ExecutePartyInfluenceResult> {
  return executePartyInfluenceAtomically(input, "national");
}

export { calculatePartyInfluenceChance } from "./partyExecutorCalculations";
export { hasActivePlayersInState } from "./partyExecutorValidation";

/**
 * Display label for the race an NPP is currently standing in, for the roster's
 * "Running: ..." tag. Uses the country-aware election-type map so non-US races
 * read as their own chamber rather than a raw type string, and only names the
 * state when the seat sits outside the NPP's home state (the roster row already
 * prints the home state beside the name).
 *
 * Nationwide races (president, and any other country-level seat) store the
 * COUNTRY id in `election.state` rather than a region id, so they always look
 * like they sit outside the home state. Skip the prefix for those, or a
 * presidential run renders as "US President".
 */
function buildCandidacyLabel(
  election:
    Pick<Election, "state" | "electionType" | "senateClass" | "chamberClass"> | null | undefined,
  countryId: CountryId,
  homeState: string
): string | null {
  if (!election) return null;
  const chamber = formatElectionTypeLabel(election.electionType, countryId);
  const classSuffix =
    election.electionType === "senate" && election.senateClass
      ? ` (Class ${election.senateClass})`
      : election.chamberClass
        ? ` (Class ${election.chamberClass})`
        : "";
  const isNationwide = election.state === countryId;
  const statePrefix =
    election.state && !isNationwide && election.state !== homeState ? `${election.state} ` : "";
  return `${statePrefix}${chamber}${classSuffix}`;
}

export async function getStatePartyInfluenceOptions(
  statePartyOrg: StatePartyOrg,
  party: PoliticalParty,
  includeLeadershipBonus = false
): Promise<{
  politicalStrength: number;
  treasury: number;
  partyName: string;
  nppsInState: Array<{
    id: string;
    sequentialId: number | null;
    name: string;
    party: string;
    estimatedChance: number;
    stats: {
      favorability: number;
      politicalInfluence: number;
      loyalty: number;
      ambition: number;
      stubbornness: number;
    };
    currentOfficeLabel?: string | null;
    activeCandidacyLabel?: string | null;
  }>;
}> {
  const db = await getDb();

  const npps = await nppsCollection(db)
    .find({
      homeState: statePartyOrg.stateId,
      party: statePartyOrg.partyId,
      retiredAt: null,
      ...(party.countryId === COUNTRY_CONFIGS.US.id
        ? {
            $or: [
              { countryId: party.countryId },
              { countryId: { $exists: false } },
              { countryId: { $type: "null" as const } },
            ],
          }
        : { countryId: party.countryId }),
    })
    .toArray();
  const nppIds = npps.map((npp) => npp._id);
  const candidacies =
    nppIds.length > 0
      ? await electionCandidatesCollection(db)
          .find({
            nppId: { $in: nppIds },
            status: "active",
          })
          .toArray()
      : [];
  const electionIds = candidacies.map((candidate) => candidate.electionId);
  const elections =
    electionIds.length > 0
      ? await electionsCollection(db)
          .find(
            { _id: { $in: electionIds } },
            { projection: { _id: 1, electionType: 1, state: 1, senateClass: 1, chamberClass: 1 } }
          )
          .toArray()
      : [];
  const electionMap = new Map(elections.map((election) => [election._id.toString(), election]));

  const nppsWithChances = npps.map((npp) => {
    const calculation = calculatePartyInfluenceChance(
      npp,
      statePartyOrg.partyId,
      statePartyOrg.organization,
      0,
      includeLeadershipBonus ? STATE_PARTY_INFLUENCE_HIDDEN_BONUS : 0
    );
    const activeCandidacy = candidacies.find((candidate) => candidate.nppId?.equals(npp._id));
    const activeElection = activeCandidacy
      ? electionMap.get(activeCandidacy.electionId.toString())
      : null;
    return {
      id: npp._id.toString(),
      sequentialId: npp.sequentialId ?? null,
      name: npp.name,
      party: npp.party,
      estimatedChance: calculation.finalChance,
      stats: {
        favorability: npp.favorability,
        politicalInfluence: npp.politicalInfluence,
        loyalty: npp.personality.loyalty,
        ambition: npp.personality.ambition,
        stubbornness: npp.personality.stubbornness,
      },
      currentOfficeLabel: npp.currentOffice
        ? getOfficeLabel(npp.currentOffice, party.countryId)
        : null,
      activeCandidacyLabel: buildCandidacyLabel(activeElection, party.countryId, npp.homeState),
    };
  });

  return {
    politicalStrength: statePartyOrg.politicalStrength || 0,
    treasury: statePartyOrg.treasury,
    partyName: party.name,
    nppsInState: nppsWithChances,
  };
}

export async function getNationalPartyInfluenceOptions(party: PoliticalParty): Promise<{
  politicalStrength: number;
  treasury: number;
  partyName: string;
  availableStates: string[];
  stateNames: Record<string, string>;
  targetStates: Array<{
    id: string;
    name: string;
    actionCost: number;
    fundCost: number;
    currentNPPs: number;
    maxSlots: number;
    full: boolean;
    /** False when the party has no presence in or next to this region. */
    inFrontier: boolean;
  }>;
  nppsByState: Record<
    string,
    Array<{
      id: string;
      sequentialId: number | null;
      name: string;
      party: string;
      estimatedChance: number;
      stats: {
        favorability: number;
        politicalInfluence: number;
        loyalty: number;
        ambition: number;
        stubbornness: number;
      };
      currentOfficeLabel?: string | null;
      activeCandidacyLabel?: string | null;
    }>
  >;
}> {
  const db = await getDb();
  const partyId = String(party.sequentialId);
  const countryId = party.countryId ?? "US";
  const states = await statesCollection(db)
    .find({ countryId }, { projection: { _id: 1, name: 1 } })
    .toArray();
  const stateIds = states.map((state) => state._id);
  const stateNames = Object.fromEntries(states.map((state) => [state._id, state.name]));

  const npps = await nppsCollection(db)
    .find({
      homeState: { $in: stateIds },
      party: partyId,
      retiredAt: null,
    })
    .toArray();

  const nppsByState: Record<
    string,
    Array<{
      id: string;
      sequentialId: number | null;
      name: string;
      party: string;
      estimatedChance: number;
      stats: {
        favorability: number;
        politicalInfluence: number;
        loyalty: number;
        ambition: number;
        stubbornness: number;
      };
      currentOfficeLabel?: string | null;
      activeCandidacyLabel?: string | null;
    }>
  > = {};

  const allStatePartyKeys = stateIds.map((id) => `${id}_${partyId}`);
  const statePartyOrgs =
    allStatePartyKeys.length > 0
      ? await statePartyOrgCollection(db)
          .find({ _id: { $in: allStatePartyKeys } })
          .toArray()
      : [];
  const orgByStateKey = new Map(statePartyOrgs.map((o) => [o._id, o]));

  // Enrich with candidacy / office info so the roster filters work.
  const nppIds = npps.map((npp) => npp._id);
  const candidacies =
    nppIds.length > 0
      ? await electionCandidatesCollection(db)
          .find({ nppId: { $in: nppIds }, status: "active" })
          .toArray()
      : [];
  const electionIds = candidacies.map((c) => c.electionId);
  const elections =
    electionIds.length > 0
      ? await electionsCollection(db)
          .find(
            { _id: { $in: electionIds } },
            { projection: { _id: 1, electionType: 1, state: 1, senateClass: 1, chamberClass: 1 } }
          )
          .toArray()
      : [];
  const electionMap = new Map(elections.map((e) => [e._id.toString(), e]));

  for (const npp of npps) {
    const statePartyKey = `${npp.homeState}_${partyId}`;
    const statePartyOrg = orgByStateKey.get(statePartyKey);
    const orgLevel = statePartyOrg?.organization || 50;
    const calculation = calculatePartyInfluenceChance(npp, partyId, orgLevel, 0);

    if (!nppsByState[npp.homeState]) {
      nppsByState[npp.homeState] = [];
    }
    const activeCandidacy = candidacies.find((c) => c.nppId?.equals(npp._id));
    const activeElection = activeCandidacy
      ? electionMap.get(activeCandidacy.electionId.toString())
      : null;
    nppsByState[npp.homeState].push({
      id: npp._id.toString(),
      sequentialId: npp.sequentialId ?? null,
      name: npp.name,
      party: npp.party,
      estimatedChance: calculation.finalChance,
      stats: {
        favorability: npp.favorability,
        politicalInfluence: npp.politicalInfluence,
        loyalty: npp.personality.loyalty,
        ambition: npp.personality.ambition,
        stubbornness: npp.personality.stubbornness,
      },
      currentOfficeLabel: npp.currentOffice ? getOfficeLabel(npp.currentOffice, countryId) : null,
      activeCandidacyLabel: buildCandidacyLabel(activeElection, countryId, npp.homeState),
    });
  }

  // Relocation capacity is roster-aware — see `calculateRelocationCapacity`. The
  // picker must use the same rule the executor enforces, or a target renders as
  // selectable and is then refused (or vice versa).
  const partyNppCount = npps.length;
  // Growth frontier: relocation is gated on it in `partyExecutorValidation`, so
  // the picker must report it too or a target renders selectable and is then
  // refused. Reuses the already-loaded region list to avoid re-reading states.
  const { presence, frontier } = await getPartyFrontier(
    db,
    countryId,
    partyId,
    states.map((state) => state._id)
  );
  const targetStates = states.map((state) => {
    const currentNPPs = nppsByState[state._id]?.length ?? 0;
    const orgLevel = orgByStateKey.get(`${state._id}_${partyId}`)?.organization ?? 0;
    const maxSlots = calculateRelocationCapacity(orgLevel, partyNppCount, states.length);
    return {
      id: state._id,
      name: state.name,
      // Relocation costs a flat 1 AP like every other management action.
      actionCost: NPP_MANAGEMENT_AP_COST,
      fundCost: 0,
      currentNPPs,
      maxSlots,
      full: currentNPPs >= maxSlots,
      inFrontier: isInFrontier(presence, frontier, state._id),
    };
  });

  return {
    politicalStrength: party.politicalStrength || 0,
    treasury: party.treasury,
    partyName: party.name,
    availableStates: stateIds,
    stateNames,
    targetStates,
    nppsByState,
  };
}
