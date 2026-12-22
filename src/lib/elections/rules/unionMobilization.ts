export interface StateUnionSignal {
  avgUnionization: number;
  activeDisputeCount: number;
  workerTotal: number;
}

export const UNION_TURNOUT_LIFT_CAP = 7;
export const UNION_LABOUR_APPEAL_CAP = 0.08;

/**
 * Compute worker-weighted union density and live industrial dispute count for
 * one region from sector records.
 */
export function computeStateUnionSignal(
  sectors: ReadonlyArray<{ _id?: { toString(): string }; workers?: number; unionization?: number }>,
  activeDisputeSectorIds: ReadonlySet<string>
): StateUnionSignal | null {
  let workerTotal = 0;
  let unionWeightedSum = 0;
  let disputeHits = 0;

  for (const sector of sectors) {
    const workers =
      typeof sector.workers === "number" && Number.isFinite(sector.workers) && sector.workers > 0
        ? sector.workers
        : 0;
    const unionization =
      typeof sector.unionization === "number" && Number.isFinite(sector.unionization)
        ? Math.max(0, Math.min(100, sector.unionization))
        : 0;
    if (workers > 0) {
      workerTotal += workers;
      unionWeightedSum += workers * unionization;
    }
    if (sector._id && activeDisputeSectorIds.has(sector._id.toString())) {
      disputeHits += 1;
    }
  }

  if (workerTotal <= 0 && disputeHits === 0) return null;
  const avgUnionization = workerTotal > 0 ? unionWeightedSum / workerTotal : 0;
  return {
    avgUnionization,
    activeDisputeCount: disputeHits,
    workerTotal,
  };
}

/**
 * Working-class and non-college turnout boost in percentage points from local
 * union density and active labour disputes. Feeds demographic cell turnout via
 * `granularElectorate`.
 */
export function unionWorkingClassTurnoutBoostByBucket(
  signal: StateUnionSignal | null | undefined
): Record<string, number> | undefined {
  if (!signal) return undefined;
  const densityLift = Math.max(0, signal.avgUnionization - 15) * 0.08;
  const strikeLift = Math.min(3, signal.activeDisputeCount * 1.5);
  const lift = Math.min(UNION_TURNOUT_LIFT_CAP, densityLift + strikeLift);
  if (lift <= 0.05) return undefined;

  return {
    "wealth:low": lift,
    "wealth:middle": lift * 0.5,
    "education:no_college": lift * 0.75,
    "income:low": lift,
    "income:middle": lift * 0.4,
    "education:no_qualifications": lift * 0.75,
    "education:gcse_equivalent": lift * 0.5,
  };
}

/**
 * Pro-labour / economically left candidate weight lift in strongly unionized
 * or strike-hit states. Right-economic candidates stay neutral at 1.0x.
 */
export function unionLabourCandidateMultiplier(
  signal: StateUnionSignal | null | undefined,
  candidateEP: number
): number {
  if (!signal || candidateEP >= 0) return 1;
  if (signal.avgUnionization < 20 && signal.activeDisputeCount === 0) return 1;
  const intensity = Math.min(
    1,
    Math.max(0, (signal.avgUnionization - 15) / 50) + signal.activeDisputeCount * 0.25
  );
  const leftAlignment = Math.max(0, -candidateEP / 5);
  return 1 + Math.min(UNION_LABOUR_APPEAL_CAP, intensity * leftAlignment * UNION_LABOUR_APPEAL_CAP);
}
