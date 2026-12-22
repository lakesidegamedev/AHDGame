import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import type { ClientSession, Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { z } from "zod";
import { errorResponse } from "@/lib/api/errors";
import { CAMPAIGN_ACTION_LIMITS, checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { getElectoralVoteUnits, getTravelActionCost } from "@/lib/constants/states";
import { getMoneyFlowReceiptsCollection } from "@/lib/db/collections/moneyFlowReceipts";
import {
  applyKeyedUpdate,
  claimMoneyFlowReceipt,
  makeLegStep,
  MoneyFlowKeyConflictError,
  runMoneyFlowSteps,
  type MoneyFlowLegOutcome,
  type MoneyFlowStep,
  type MoneyFlowStepRef,
} from "@/lib/db/nonAtomicMoneyFlow";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { runWithOptionalTransaction } from "@/lib/db/runWithOptionalTransaction";
import type { Character } from "@/lib/db/types/character";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import { resolveElectionRouteParam } from "@/lib/elections/electionParamResolution";

const stateFocusSchema = z.object({
  stateId: z.string().min(1),
});

export interface ValidatedPresidentialFocusRequest {
  db: Db;
  stateId: string;
  preset: string | undefined;
  election: Election;
  character: Character;
  userId: string;
  isAdmin: boolean;
}

/**
 * Shared auth, rate-limit, state code, and active presidential election validation
 * for travel, running-mate/travel, and primary-campaign routes.
 */
export async function validatePresidentialFocusRequest(
  request: Request,
  params: Promise<{ id: string }>,
  nonPresidentMessage: string
): Promise<
  { ok: true; data: ValidatedPresidentialFocusRequest } | { ok: false; response: NextResponse }
> {
  const auth = await requireAuthWithCharacter();
  if (!auth.ok) return { ok: false, response: auth.response };

  const limit = checkRateLimit(
    `election:${auth.user.userId}`,
    CAMPAIGN_ACTION_LIMITS.maxRequests,
    CAMPAIGN_ACTION_LIMITS.windowMs
  );
  if (!limit.ok) return { ok: false, response: rateLimitResponse(limit.retryAfter) };

  const parsed = await parseJsonBody(request, stateFocusSchema);
  if (!parsed.success) {
    return { ok: false, response: errorResponse(parsed.status, parsed.error) };
  }

  const { stateId } = parsed.data;
  const { id: electionId } = await params;

  const db = await getDb();
  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { preset: 1 } }
  );
  const validStates = new Set(getElectoralVoteUnits(gameState?.preset).map((u) => u.stateId));
  if (!validStates.has(stateId)) {
    return { ok: false, response: errorResponse(400, "Invalid US state code") };
  }

  const resolved = await resolveElectionRouteParam(db, electionId);
  if (!resolved.ok) {
    return {
      ok: false,
      response:
        resolved.reason === "invalid_id"
          ? errorResponse(400, "Invalid election ID")
          : errorResponse(404, "Election not found"),
    };
  }

  const election = resolved.election;
  if (election.electionType !== "president") {
    return { ok: false, response: errorResponse(400, nonPresidentMessage) };
  }
  if (election.status !== "active") {
    return { ok: false, response: errorResponse(400, "Election is not active") };
  }

  return {
    ok: true,
    data: {
      db,
      stateId,
      preset: gameState?.preset,
      election,
      character: auth.user.character,
      userId: auth.user.userId,
      isAdmin: auth.user.isAdmin ?? false,
    },
  };
}

export interface RunStateFocusMoveInput {
  request: Request;
  db: Db;
  character: Character;
  candidate: ElectionCandidate;
  election: Election;
  stateId: string;
  preset: string | undefined;
  flowKind: "travel" | "primary" | "rm-travel";
  stepName: string;
  stateField: "travelState" | "primaryCampaignState" | "runningMateTravelState";
  alreadyMessage: string;
  insufficientPrefix: string;
  conflictMessage: string;
  successMessage: string;
  phase: "primary" | "general";
  previousFilter: Record<string, unknown>;
  candidateSet: (now: Date) => Record<string, unknown>;
  extraPreSteps?: (flowKey: string, now: Date) => MoneyFlowStep[];
  checkExtraPrecondition?: (recovering: boolean) => Promise<NextResponse | null>;
  onExtraStepError?: () => NextResponse;
}

/**
 * Executes an idempotent actions-debit + candidate state-focus update via MoneyFlow receipts.
 */
export async function executePresidentialStateFocusMove(
  input: RunStateFocusMoveInput
): Promise<NextResponse> {
  const {
    request,
    db,
    character,
    candidate,
    election,
    stateId,
    preset,
    flowKind,
    stepName,
    stateField,
    alreadyMessage,
    insufficientPrefix,
    conflictMessage,
    successMessage,
    phase,
    previousFilter,
    candidateSet,
    extraPreSteps,
    checkExtraPrecondition,
    onExtraStepError,
  } = input;

  const actionCost = getTravelActionCost(stateId, preset);
  const headerKey = request.headers.get("Idempotency-Key");
  if (headerKey !== null && (headerKey.length === 0 || headerKey.length > 128)) {
    return errorResponse(400, "Invalid Idempotency-Key header");
  }

  const flowKey = headerKey ?? randomUUID();
  const fingerprint = `${character._id.toHexString()}:${candidate._id.toHexString()}:${flowKind}:${stateId}:${actionCost}`;
  const receipts = await getMoneyFlowReceiptsCollection(db);
  const previousReceipt = headerKey ? await receipts.findOne({ _id: flowKey }) : null;
  if (previousReceipt && previousReceipt.fingerprint !== fingerprint) {
    throw new MoneyFlowKeyConflictError(flowKey);
  }
  if (previousReceipt?.status === "completed") {
    return NextResponse.json({
      success: true,
      message: successMessage,
      [stateField]: stateId,
      actionsCost: actionCost,
      duplicate: true,
    });
  }

  const recovering = previousReceipt?.status === "in_progress";
  if (!recovering && candidate[stateField] === stateId) {
    return errorResponse(400, alreadyMessage);
  }
  if (!recovering) {
    const freshChar = await charactersCollection(db).findOne(
      { _id: character._id },
      { projection: { actions: 1 } }
    );
    if (!freshChar || freshChar.actions < actionCost) {
      return errorResponse(400, `${insufficientPrefix} costs ${actionCost} actions.`);
    }
  }

  if (checkExtraPrecondition) {
    const extraError = await checkExtraPrecondition(recovering);
    if (extraError) return extraError;
  }

  const now = new Date();
  const characters = charactersCollection(db);
  const candidates = electionCandidatesCollection(db);
  const preSteps = extraPreSteps ? extraPreSteps(flowKey, now) : [];
  const actionsStepIndex = preSteps.length;

  const mapStepError = (step: MoneyFlowStepRef, outcome: MoneyFlowLegOutcome): Error => {
    if (step.index < actionsStepIndex) return new Error("EXTRA_STEP_FAILED");
    if (step.index === actionsStepIndex) return new Error("INSUFFICIENT_ACTIONS");
    if (outcome === "missing") return new Error("TRAVEL_CONFLICT");
    return new Error("TRAVEL_CONFLICT");
  };

  const runMove = async (session?: ClientSession) => {
    const opts = session ? { session } : {};
    const claim = await claimMoneyFlowReceipt(receipts, flowKey, fingerprint, opts);
    if (claim === "duplicate") return claim;
    await runMoneyFlowSteps(
      receipts,
      flowKey,
      [
        ...preSteps,
        makeLegStep(flowKey, {
          name: "actions-debit",
          collection: characters,
          docId: character._id,
          field: "actions",
          delta: -actionCost,
          minBalance: actionCost,
          set: { updatedAt: now },
        }),
        {
          name: stepName,
          apply: (stepOpts) =>
            applyKeyedUpdate(
              flowKey,
              {
                collection: candidates,
                filter: { _id: candidate._id, ...previousFilter },
                update: { $set: candidateSet(now) },
              },
              stepOpts ?? {}
            ),
        },
      ],
      mapStepError,
      opts
    );
    return claim;
  };

  let claim: string;
  try {
    claim = await runWithOptionalTransaction(
      async (session) => runMove(session),
      async () => runMove()
    );
  } catch (error) {
    if ((error as Error).message === "EXTRA_STEP_FAILED" && onExtraStepError) {
      return onExtraStepError();
    }
    if ((error as Error).message === "INSUFFICIENT_ACTIONS") {
      return errorResponse(400, `${insufficientPrefix} costs ${actionCost} actions.`);
    }
    if ((error as Error).message === "TRAVEL_CONFLICT") {
      return errorResponse(409, conflictMessage);
    }
    throw error;
  }

  return NextResponse.json({
    success: true,
    message: successMessage,
    [stateField]: stateId,
    actionsCost: actionCost,
    ...(claim !== "fresh" ? { duplicate: true } : {}),
    electionType: election.electionType,
    phase,
  });
}
