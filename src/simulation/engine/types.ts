import type { Db } from "mongodb";
import type {
  Character,
  GameConfig,
  GameIteration,
  GameState,
  State,
  TurnLog,
  TurnPhaseSkipReason,
  TurnPhaseTelemetryMap,
} from "@/lib/db/types";
import type { TurnEngine } from "@/simulation/engine/turnEngine";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";

export interface TurnExecutionContext {
  db: Db;
  gameState: GameState;
  config: GameConfig | null;
  activeIteration?: GameIteration;
  /**
   * Engine this turn started on. Every phase implementation choice goes through
   * `selectPhaseImplementation(context.engine, ...)`, so a turn resolves its
   * engine exactly once and cannot mix engines across phases.
   */
  engine: TurnEngine;
  newTurn: number;
  calendarTurn: number;
  currentYear: number;
  gameNow: Date;
  realNow: Date;
  startTimeMs: number;
  /** Resolved once per turn from the resilience stage: use the stamped, rerun-safe write paths. */
  rerunSafe?: boolean;
  nextTurnTime: Date;
  characters: Character[];
  states: State[];
  stateMap: Map<string, State>;
  warnings: string[];
  phaseStatuses: TurnPhaseTelemetryMap;
  phaseResults: TurnLog["phases"];
  /** Cached national and state mechanical law levers populated without extra DB queries. */
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>;
  lawLeversByState?: ReadonlyMap<string, Partial<LawLevers>>;
}

export interface TurnPhaseRuntime {
  runPhase<T>(
    name: string,
    fn: () => Promise<T>,
    options?: { checkpoint?: boolean }
  ): Promise<T | null>;
  markPhaseSkipped(phase: string, reason: TurnPhaseSkipReason, message: string): Promise<void>;
  /**
   * Resolves once every phase that timed out has actually stopped. A timeout
   * does not cancel the phase function, so the turn must await this before it
   * commits or releases its lock.
   */
  drainTimedOutPhases?(): Promise<void>;
  /**
   * The phase result a dependent phase needs, or an explicit failure. On a crash
   * resume, distinguishes an interrupted phase from a completed one whose stored
   * result is missing; neither reruns and neither becomes a zero flow.
   */
  requirePhaseResult<T>(phase: string, result: T | null, dependent: string): T;
  /**
   * False when the turn's phase predicate excludes the phase (a sim profile or a
   * timed economy pause), so a dependent can skip instead of demanding a result
   * that was never going to exist. Optional so test doubles need not implement it.
   */
  isPhaseEligible?(phase: string): boolean;
  /** How a crash resume answered a result-carrying phase; null when it ran normally. */
  resumeResultOutcome(phase: string): "restored" | "missing" | "interrupted" | null;
}

export interface CompletedTurnPhaseObservation {
  name: string;
  result: unknown;
}

export interface TurnPhaseAdapter {
  key: string;
  execute(context: TurnExecutionContext, runtime: TurnPhaseRuntime): Promise<void>;
}
