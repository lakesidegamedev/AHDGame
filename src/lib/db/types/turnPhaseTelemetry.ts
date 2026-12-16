export type TurnPhaseExecutionStatus =
  "pending" | "running" | "completed" | "skipped" | "failed" | "notReached";

/**
 * `clean`: every phase that ran completed. `degraded`: the turn committed, but
 * at least one phase failed, or was skipped because an upstream phase failed,
 * so its work for this turn did not happen.
 */
/**
 * `incomplete`: the turn committed, but a money-moving step was interrupted by
 * a process death and not rerun, or a step never ran. Never a success.
 */
export type TurnOutcome = "clean" | "degraded" | "incomplete";

export type TurnPhaseSkipReason =
  | "conditional"
  | "featureDisabled"
  | "countryInactive"
  | "upstreamAbort"
  | "manualPause"
  | "simElectionsOnly"
  /** Failed with TurnMustStopError: the turn stopped and a resume reruns the phase. */
  | "mustStop"
  | "other";

export interface TurnPhaseTelemetry {
  status: TurnPhaseExecutionStatus;
  startedAt: Date | null;
  completedAt: Date | null;
  updatedAt: Date;
  reason: TurnPhaseSkipReason | null;
  message: string | null;
  /** Mongo commands observed when driver monitoring is active. */
  roundTrips?: number;
  /** The phase's round-trip budget at the time it ran. */
  roundTripBudget?: number;
  /** True when roundTrips exceeded roundTripBudget. Warn-only, never fails the turn. */
  overBudget?: boolean;
  /**
   * Write commands (insert/update/delete/findAndModify) the phase issued.
   * Counted from the driver command monitor; see mongoRoundTrips.ts.
   */
  writeCommands?: number;
  /**
   * Documents inserted or modified by those write commands. This is the
   * number that matters on production: disk cost is per written document and
   * per index entry, not per game entity changed.
   */
  documentsWritten?: number;
  /** BSON payload bytes of inserted documents. Recorded only under the profiler. */
  writeBytes?: number;
  /**
   * Largest write targets, recorded for phases that wrote at least
   * `TOP_WRITE_COLLECTIONS_MIN_DOCUMENTS` documents, so a phase writing a
   * forensic log row per money leg is obvious from the turn log.
   */
  topWriteCollections?: Array<{ collection: string; documents: number }>;
  /**
   * Largest command sources, recorded for phases with at least
   * TOP_COLLECTIONS_MIN_ROUND_TRIPS round trips so N+1s are visible without a
   * profiled replay.
   */
  topCollections?: Array<{ collection: string; roundTrips: number }>;
  /** Thread CPU includes other callbacks on the same thread during the interval. */
  substeps?: Record<
    string,
    { ms: number; threadCpuMs?: number; roundTrips?: number; calls: number }
  >;
  /**
   * Set on a phase a crash-resumed turn skipped because the dead holder already
   * applied it: how that holder left it. A second crash reads this so the phase
   * still never runs again.
   */
  resumeCarried?: "completed" | "interrupted";
}

export type TurnPhaseTelemetryMap = Record<string, TurnPhaseTelemetry>;
