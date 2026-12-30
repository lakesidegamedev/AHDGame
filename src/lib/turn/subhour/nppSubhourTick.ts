import { subhourHolderId } from "@/lib/turn/turnLockHolder";
import type { Db } from "mongodb";
import * as Sentry from "@sentry/nextjs";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import type { GameState } from "@/lib/db/types/gameState";
import { getDb } from "@/lib/mongodb";
import { runInAuditContext, voidWithCapture } from "@/lib/observability/context";
import { logger } from "@/lib/observability/logger";
import { isSingleplayer } from "@/lib/singleplayer";
import { computeGameNow } from "@/lib/time/computeGameNow";
import { getEconomyPausePredicate } from "@/lib/turn/economyPause";
import { shouldPauseFoundingCrisisOpenings } from "@/lib/crises/rules/foundingCrisisPause";
import { processAutoDisasterTurn } from "@/lib/turn/autoDisasterTurn";
import { processAutoCrisisTurn } from "@/lib/turn/autoCrisisTurn";
import { processNppBillSponsorship } from "@/lib/turn/npp/billSponsorship";
import { processNppActions } from "@/lib/turn/nppActionProcessing";
import { processNPPTurn } from "@/lib/turn/nppBehavior";
import { runNppCorporateAttacks } from "@/lib/turn/nppCorporateAttacks";
import { TURN_LOCK_HEARTBEAT_MS } from "@/lib/turn/processingLock";
import {
  beginActiveTurnDrainScope,
  isTurnShutdownDrainRequested,
} from "@/lib/turn/turnShutdownDrain";
import { processNppUnionBehavior } from "@/lib/turn/unions/nppUnionBehavior";
import { calendarTurn } from "@/lib/utils/gameDate";
import type { TurnExecutionContext, TurnPhaseRuntime } from "@/simulation/engine/types";
import { getSimTurnPhasePredicate } from "@/simulation/phases/simTurnProfiles";

const GROUP_PHASES = {
  postTurn: [
    "nppCorpDecisions",
    "nppSupplyAgreements",
    "nppCeoCareerPasses",
    "nppProspecting",
    "nppCorpTreasury",
    "nppCapitalActions",
    "nppVentureStarts",
    "equityLiquidity",
    "staleCandidateCleanup",
    "worldEventsMaintenance",
  ],
  groupA: ["nppCorporateAttacks", "nppUnionBehavior"],
  groupB: [
    "generateChallengers",
    "nppBillSponsorship",
    "nppBehavior",
    "nppPartyRenewal",
    "nppActionProcessing",
  ],
  preTurn: ["autoDisasterTurn", "autoCrisisTurn", "nppFundInvesting"],
} as const;

export type NppSubhourGroup = keyof typeof GROUP_PHASES;
type NppSubhourPhase = (typeof GROUP_PHASES)[NppSubhourGroup][number];

// Workflow metadata on the GameState singleton. World rebuild drops this field.
type NppSubhourState = GameState & {
  subhourNppTurns?: {
    attempted?: Partial<Record<NppSubhourGroup, number>>;
    retryAttempted?: Partial<Record<NppSubhourGroup, number>>;
    completed?: Partial<Record<NppSubhourPhase, number>>;
  };
};

export function nppPhaseCompletedSubhour(
  context: Pick<TurnExecutionContext, "gameState" | "config" | "newTurn">,
  phase: NppSubhourPhase
): boolean {
  const state: NppSubhourState = context.gameState;
  const completedTurn = state?.subhourNppTurns?.completed?.[phase];
  return (
    completedTurn !== undefined &&
    completedTurn === context.newTurn &&
    !state.fastMode &&
    !context.config?.simSandbox &&
    !isSingleplayer()
  );
}

export async function runNppPhaseWithHourlyFallback<T>(
  context: Pick<TurnExecutionContext, "gameState" | "config" | "newTurn">,
  runtime: TurnPhaseRuntime,
  phase: NppSubhourPhase,
  run: () => Promise<T>
): Promise<T | null> {
  if (nppPhaseCompletedSubhour(context, phase)) {
    await runtime.markPhaseSkipped(phase, "conditional", "handled in sub-hour tick");
    return null;
  }
  return runtime.runPhase(phase, run);
}

export async function runNppBillSponsorshipForTurn(
  db: Db,
  gameNow: Date,
  realNow: Date,
  turn: number
): Promise<{ billsProposed: number }> {
  const { loadNPPContext } = await import("@/lib/turn/npp/context");
  const context = await loadNPPContext(gameNow, {
    db,
    billDeadlineNow: realNow,
    currentTurn: turn,
  });
  const billsProposed = await processNppBillSponsorship(context);
  if (billsProposed > 0) {
    logger.info("Turn", `NPP bill sponsorship: ${billsProposed} bills introduced`);
  }
  return { billsProposed };
}

async function loadNppFinanceRefs(db: Db) {
  const [config, rates] = await Promise.all([
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { prospectingEnabled: 1, ledgerShadow: 1 } }
    ),
    exchangeRatesCollection(db)
      .find({}, { projection: { currencyCode: 1, rate: 1 } })
      .toArray(),
  ]);
  return {
    prospectingEnabled: config?.prospectingEnabled === true,
    ledgerShadow: config?.ledgerShadow === true,
    exchangeRates: new Map(rates.map(({ currencyCode, rate }) => [currencyCode, rate])),
  };
}

export async function runNppSubhourTick(
  group: NppSubhourGroup,
  now: Date = new Date(),
  db?: Db
): Promise<{ turn: number; steps: Record<string, object>; ms: number } | null> {
  if (isSingleplayer()) return null;
  const started = Date.now();
  const database = db ?? (await getDb());
  const collection = gameStateCollection<NppSubhourState>(database);
  const [state, config] = await Promise.all([
    collection.findOne(
      { _id: "current", isActive: true, isProcessing: { $ne: true }, fastMode: { $ne: true } },
      {
        projection: {
          currentTurn: 1,
          lastTurnProcessed: 1,
          startingYear: 1,
          preIteration: 1,
          preIterationTurns: 1,
          resetWorldId: 1,
          worldEpochId: 1,
          corporationActionsPaused: 1,
          autoCrisisPaused: 1,
          autoDisastersEnabled: 1,
          subhourNppTurns: 1,
        },
      }
    ),
    gameConfigCollection(database).findOne(
      { _id: "default" },
      { projection: { simSandbox: 1, simTurnPhaseMode: 1, economyPauseUntilTurn: 1 } }
    ),
  ]);
  if (!state || config?.simSandbox) return null;
  const turn = state.currentTurn + 1;
  const firstAttempted = state.subhourNppTurns?.attempted?.[group] === turn;
  const retryDecisions =
    group === "postTurn" &&
    firstAttempted &&
    state.subhourNppTurns?.completed?.nppCorpDecisions !== turn &&
    state.subhourNppTurns?.retryAttempted?.postTurn !== turn;
  if (firstAttempted && !retryDecisions) return null;

  const economyAllows = getEconomyPausePredicate(turn, config?.economyPauseUntilTurn);
  const profileAllows = getSimTurnPhasePredicate(config?.simTurnPhaseMode);
  const phases = GROUP_PHASES[group].filter(
    (phase) =>
      economyAllows?.(phase) !== false &&
      profileAllows?.(phase) !== false &&
      (phase !== "nppCorporateAttacks" || !state.corporationActionsPaused) &&
      (phase !== "nppVentureStarts" || !state.corporationActionsPaused) &&
      (!(phase === "autoDisasterTurn" || phase === "autoCrisisTurn") ||
        !state.corporationActionsPaused) &&
      (phase !== "autoCrisisTurn" || !shouldPauseFoundingCrisisOpenings(state.preIteration, turn))
  );
  const hasCatchup =
    group === "groupB" &&
    GROUP_PHASES.groupA.some(
      (phase) =>
        state.subhourNppTurns?.completed?.[phase] !== turn &&
        economyAllows?.(phase) !== false &&
        profileAllows?.(phase) !== false &&
        (phase !== "nppCorporateAttacks" || !state.corporationActionsPaused)
    );
  if (!phases.length && !hasCatchup) return null;
  if (isTurnShutdownDrainRequested()) return null;

  const generation = {
    _id: "current" as const,
    currentTurn: state.currentTurn,
    resetWorldId: state.resetWorldId ?? { $exists: false },
    worldEpochId: state.worldEpochId ?? { $exists: false },
  };
  const processingHolderId = subhourHolderId();
  const attempt = `subhourNppTurns.attempted.${group}`;
  const retryAttempt = `subhourNppTurns.retryAttempted.${group}`;
  const lockAt = new Date();
  // Claim the group and the shared turn lock together so the fallback cannot
  // start until the tick has published its completed phases.
  const claim = await collection.updateOne(
    {
      ...generation,
      isActive: true,
      fastMode: { $ne: true },
      isProcessing: { $ne: true },
      processingKind: null,
      processingHoldReason: null,
      processingTargetTurn: null,
      resetAdmissionId: null,
      ...(group === "groupA" && phases.includes("nppCorporateAttacks")
        ? { corporationActionsPaused: { $ne: true } }
        : {}),
      [retryDecisions ? retryAttempt : attempt]: { $ne: turn },
    },
    {
      $set: {
        [attempt]: turn,
        ...(retryDecisions ? { [retryAttempt]: turn } : {}),
        isProcessing: true,
        processingKind: "subhour",
        processingHolderId,
        processingStartedAt: lockAt,
        processingHeartbeatAt: lockAt,
        processingAbandonedAt: null,
      },
    }
  );
  if (claim.matchedCount !== 1) return null;

  const owned = {
    ...generation,
    isProcessing: true,
    processingKind: "subhour" as const,
    processingHolderId,
  };
  const heartbeat = setInterval(() => {
    voidWithCapture(collection.updateOne(owned, { $set: { processingHeartbeatAt: new Date() } }), {
      tags: { component: "cron", job: "nppSubhourHeartbeat" },
    });
  }, TURN_LOCK_HEARTBEAT_MS).unref();

  const releaseDrainScope = beginActiveTurnDrainScope();
  const steps: Record<string, object> = {};
  try {
    const gameNow = computeGameNow(state.lastTurnProcessed, now.getTime());
    const calendar = calendarTurn(turn, {
      preIterationActive: state.preIteration?.active,
      preIterationTurns: state.preIterationTurns,
    });
    const currentYear =
      (state.startingYear ?? STARTING_YEAR) + Math.floor((calendar - 1) / TURNS_PER_YEAR);
    let financeRefs: ReturnType<typeof loadNppFinanceRefs> | undefined;
    const financeRefsReady = () => (financeRefs ??= loadNppFinanceRefs(database));
    const run = {
      autoDisasterTurn: async () => {
        await processAutoDisasterTurn(database, turn, {
          autoCrisisPaused:
            shouldPauseFoundingCrisisOpenings(state.preIteration, turn) ||
            state.autoCrisisPaused === true,
          autoDisastersEnabled: state.autoDisastersEnabled,
          startingYear: state.startingYear,
        });
        return { completed: true };
      },
      autoCrisisTurn: async () => {
        await processAutoCrisisTurn(database, turn, state);
        return { completed: true };
      },
      nppCorporateAttacks: async () => ({
        attacks: await runNppCorporateAttacks(database, turn, gameNow),
      }),
      nppUnionBehavior: () => processNppUnionBehavior(database, turn),
      nppBillSponsorship: () => runNppBillSponsorshipForTurn(database, gameNow, now, turn),
      nppBehavior: () =>
        processNPPTurn(gameNow, { billDeadlineNow: now, currentTurn: turn, currentYear }),
      nppActionProcessing: () => processNppActions(database, turn),
      nppCorpDecisions: async () =>
        (
          await import("@/lib/turn/corporation/corporationTurnSideEffects")
        ).runNppCorporationDecisionsSubhour(database, turn, now, state.worldEpochId),
      nppSupplyAgreements: async () =>
        (await import("@/lib/turn/npp/nppSupplyAgreements")).processNppSupplyAgreements(
          database,
          turn,
          gameNow,
          true
        ),
      nppCeoCareerPasses: async () =>
        (await import("@/lib/turn/corporation/nppCeoPay")).runNppCeoCareerSubhour(database, turn),
      nppProspecting: async () => {
        const refs = await financeRefsReady();
        return {
          launched: await (
            await import("@/lib/turn/npp/nppProspecting")
          ).processNppProspecting(database, turn, now, {
            prospectingEnabled: refs.prospectingEnabled,
          }),
        };
      },
      nppCorpTreasury: async () => {
        const refs = await financeRefsReady();
        return {
          actions: await (
            await import("@/lib/turn/npp/nppCorpTreasury")
          ).processNppCorpTreasury(database, turn, now, {
            exchangeRates: refs.exchangeRates,
            ledgerShadow: refs.ledgerShadow,
          }),
        };
      },
      nppCapitalActions: async () => {
        const refs = await financeRefsReady();
        return (await import("@/lib/turn/npp/nppCapitalActionsPass")).processNppCapitalActions(
          database,
          turn,
          now,
          {
            exchangeRates: refs.exchangeRates,
          }
        );
      },
      nppVentureStarts: async () =>
        (
          await import("@/lib/turn/corporation/corporationTurnSideEffects")
        ).runNppVentureStartsSubhour(database, turn),
      equityLiquidity: async () =>
        (await import("@/lib/indexFunds/fundCron")).runEquityLiquiditySubhour(database, turn),
      staleCandidateCleanup: async () => {
        await (await import("@/lib/elections/scheduling")).cleanupStaleElectionCandidates(gameNow);
        return { completed: true };
      },
      worldEventsMaintenance: async () => ({
        expiredModifiers: await (
          await import("@/lib/events/substrate/countryModifiers")
        ).sweepExpiredCountryModifiers(database, turn),
      }),
      generateChallengers: async () => ({
        generated: await (
          await import("@/lib/turn/npp/challengerSupply")
        ).processChallengerGeneration(gameNow),
      }),
      nppPartyRenewal: async () =>
        (await import("@/lib/parties/partyRenewal")).processPartyRenewal(database, turn),
      nppFundInvesting: async () =>
        (await import("@/lib/indexFunds/fundCron")).runNppFundInvestingSubhour(database, turn),
    };
    const complete = async (phase: NppSubhourPhase): Promise<boolean> => {
      const result = await runInAuditContext<Promise<object>>(
        `npp-subhour:${turn}:${phase}`,
        run[phase]
      );
      steps[phase] = result;
      if (phase === "nppCorpDecisions" && "completed" in result && result.completed === false)
        return false;
      const stamp = await collection.updateOne(owned, {
        $set: { [`subhourNppTurns.completed.${phase}`]: turn },
      });
      if (stamp.matchedCount !== 1) throw new Error("NPP sub-hour tick lost its processing lock");
      return true;
    };
    const runPhases = async (groupPhases: readonly NppSubhourPhase[], stopOnError: boolean) => {
      // A retry runs under the shared lock after the first attempt: skip phases
      // already stamped for this turn so they cannot apply twice.
      const locked = await collection.findOne(owned, { projection: { subhourNppTurns: 1 } });
      if (!locked) throw new Error("NPP sub-hour tick lost its processing lock");
      const done = new Set(
        Object.entries(locked.subhourNppTurns?.completed ?? {})
          .filter(([, completedTurn]) => completedTurn === turn)
          .map(([phase]) => phase)
      );
      for (const phase of groupPhases) {
        if (done.has(phase)) continue;
        try {
          if (await complete(phase)) done.add(phase);
        } catch (error) {
          steps[phase] = { error: error instanceof Error ? error.message : String(error) };
          Sentry.captureException(error, { tags: { component: "cron", job: "nppSubhour", phase } });
          if (stopOnError) break;
        }
      }
    };
    if (group === "groupB") {
      // Read completion stamps under the shared lock so a just-finished Group A
      // tick cannot be repeated from the snapshot taken before this claim.
      const lockedState = await collection.findOne(owned, {
        projection: { subhourNppTurns: 1, corporationActionsPaused: 1 },
      });
      if (!lockedState) throw new Error("NPP sub-hour tick lost its processing lock");
      const catchup = GROUP_PHASES.groupA.filter(
        (phase) =>
          lockedState.subhourNppTurns?.completed?.[phase] !== turn &&
          economyAllows?.(phase) !== false &&
          profileAllows?.(phase) !== false &&
          (phase !== "nppCorporateAttacks" || !lockedState.corporationActionsPaused)
      );
      if (catchup.length > 0) {
        const stamp = await collection.updateOne(owned, {
          $set: { "subhourNppTurns.attempted.groupA": turn },
        });
        if (stamp.matchedCount !== 1) throw new Error("NPP sub-hour tick lost its processing lock");
        await runPhases(catchup, false);
      }
    }
    await runPhases(phases, group === "groupB");
    return { turn, steps, ms: Date.now() - started };
  } finally {
    clearInterval(heartbeat);
    try {
      await collection.updateOne(owned, {
        $set: {
          isProcessing: false,
          processingKind: null,
          processingHolderId: null,
          processingStartedAt: null,
          processingHeartbeatAt: null,
        },
      });
    } finally {
      releaseDrainScope();
    }
  }
}
