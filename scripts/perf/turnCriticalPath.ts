/**
 * Critical-path analysis and turn-time reduction projection over turn logs.
 *
 * `attributeTurn` splits overlapping wall time evenly for cost attribution.
 * Optimization projections instead need to know which phase actually sets the
 * wave barrier, how much slack separates it from the runner-up sibling, and
 * how much wall time is saved when one phase or substep shrinks or overlaps a
 * sequential neighbor.
 *
 * Pure: plain data in, plain data out. No DB, no I/O, no regular expressions.
 */

import {
  cadenceTier,
  type CadenceTier,
  type PhaseStatusLike,
  type TurnLogLike,
} from "@/lib/observability/turnAttribution";

export interface PhaseCriticality {
  phase: string;
  rawMs: number;
  soloMs: number;
  barrierLimitingMs: number;
  hiddenMs: number;
  slackToNextSiblingMs: number;
}

export interface TurnCriticalityAnalysis {
  turn: number;
  tier: CadenceTier;
  wallMs: number;
  coveredMs: number;
  phases: Record<string, PhaseCriticality>;
}

export interface PhaseReductionInput {
  phase: string;
  substep?: string;
  /** Multiplier remaining after the optimization (for example 0.25 saves 75%). */
  scaleFactor?: number;
  /** Absolute milliseconds saved on the target phase or substep. */
  savedMs?: number;
  /** Name of another phase that `phase` runs concurrently with after orchestration. */
  overlapWith?: string;
  label?: string;
}

export interface TurnReductionProjection {
  turn: number;
  tier: CadenceTier;
  baselineWallMs: number;
  projectedWallMs: number;
  soloLowerBoundSavedMs: number;
  barrierProjectedSavedMs: number;
  overlapSavedMs: number;
  pctReduction: number;
  perPhaseSavedMs: Record<string, number>;
}

export interface TierReductionStats {
  turns: number;
  meanBaselineWallMs: number;
  medianBaselineWallMs: number;
  meanProjectedWallMs: number;
  medianProjectedWallMs: number;
  meanSoloSavedMs: number;
  medianSoloSavedMs: number;
  meanBarrierSavedMs: number;
  medianBarrierSavedMs: number;
  meanPctReduction: number;
  medianPctReduction: number;
}

export interface TurnTimeProjectionSummary {
  reductions: PhaseReductionInput[];
  overall: TierReductionStats;
  byTier: Record<CadenceTier, TierReductionStats>;
  turns: TurnReductionProjection[];
}

export interface ProofExplainSummary {
  name: string;
  winningPlanStage: string;
  hasCollscan: boolean;
  totalDocsExamined: number;
  totalKeysExamined: number;
  nReturned: number;
}

export interface ProofSideMetrics {
  roundTrips: number;
  documents: number;
  bytes: number;
  writeCommands: number;
  documentsWritten: number;
  writeBytes: number;
  medianWallMs: number;
  medianThreadCpuMs: number;
  medianLatencyAdjustedWallMs: number;
  rssPeakBytes: number;
}

export interface ProofReceiptLike {
  slice: string;
  targetPhase: string;
  targetSubstep?: string;
  mode: "mongo" | "offline";
  parityOk: boolean;
  latencyMs: number;
  pairs: number;
  baseline: ProofSideMetrics;
  candidate: ProofSideMetrics;
  scaleFactor?: number;
  baselineExplain?: ProofExplainSummary[];
  candidateExplain?: ProofExplainSummary[];
  projection?: TurnTimeProjectionSummary;
}

interface PhaseInterval {
  name: string;
  a: number;
  b: number;
  rawMs: number;
  status: PhaseStatusLike;
}

const toMs = (value: Date | string): number =>
  value instanceof Date ? value.getTime() : Date.parse(value);

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const mean = (values: number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

function completedIntervals(log: TurnLogLike): {
  t0: number;
  t1: number;
  intervals: PhaseInterval[];
} {
  const t0 = toMs(log.realTime);
  const t1 = t0 + log.durationMs;
  const intervals: PhaseInterval[] = [];
  for (const [name, status] of Object.entries(log.phaseStatuses ?? {})) {
    if (status?.status !== "completed" || !status.startedAt || !status.completedAt) continue;
    const a = toMs(status.startedAt);
    const b = toMs(status.completedAt);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) continue;
    intervals.push({ name, a, b, rawMs: b - a, status });
  }
  return { t0, t1, intervals };
}

function unionCoveredMs(
  intervals: ReadonlyArray<{ a: number; b: number }>,
  t0: number,
  t1: number
): number {
  const clamped: Array<{ a: number; b: number }> = [];
  for (const iv of intervals) {
    const a = Math.max(t0, iv.a);
    const b = Math.min(t1, iv.b);
    if (b > a) clamped.push({ a, b });
  }
  if (clamped.length === 0) return 0;
  clamped.sort((x, y) => x.a - y.a || x.b - y.b);
  let total = 0;
  let curA = clamped[0]!.a;
  let curB = clamped[0]!.b;
  for (let i = 1; i < clamped.length; i++) {
    const next = clamped[i]!;
    if (next.a <= curB) {
      if (next.b > curB) curB = next.b;
    } else {
      total += curB - curA;
      curA = next.a;
      curB = next.b;
    }
  }
  total += curB - curA;
  return total;
}

/**
 * Measure solo, barrier-limiting, hidden, and sibling-slack milliseconds for
 * every completed phase in a single turn log.
 */
export function analyzePhaseCriticality(log: TurnLogLike): TurnCriticalityAnalysis {
  const { t0, t1, intervals } = completedIntervals(log);
  const cuts = [...new Set([t0, t1, ...intervals.flatMap((iv) => [iv.a, iv.b])])]
    .filter((x) => x >= t0 && x <= t1)
    .sort((x, y) => x - y);

  const phases: Record<string, PhaseCriticality> = {};
  const minSlack = new Map<string, number>();
  for (const iv of intervals) {
    phases[iv.name] = {
      phase: iv.name,
      rawMs: iv.rawMs,
      soloMs: 0,
      barrierLimitingMs: 0,
      hiddenMs: 0,
      slackToNextSiblingMs: 0,
    };
  }

  let coveredMs = 0;
  for (let i = 0; i < cuts.length - 1; i++) {
    const a = cuts[i]!;
    const b = cuts[i + 1]!;
    const width = b - a;
    if (width <= 0) continue;
    const open = intervals.filter((iv) => iv.a <= a && iv.b >= b && iv.b > iv.a);
    if (open.length === 0) continue;
    coveredMs += width;

    if (open.length === 1) {
      phases[open[0]!.name]!.soloMs += width;
      continue;
    }

    const sortedEnds = open.map((iv) => iv.b).sort((x, y) => y - x);
    const maxEnd = sortedEnds[0]!;
    const secondMaxEnd = sortedEnds[1]!;
    for (const iv of open) {
      if (iv.b !== maxEnd) continue;
      phases[iv.name]!.barrierLimitingMs += width;
      const gap = Math.max(0, iv.b - secondMaxEnd);
      const prev = minSlack.get(iv.name);
      if (prev === undefined || gap < prev) minSlack.set(iv.name, gap);
    }
  }

  for (const entry of Object.values(phases)) {
    entry.hiddenMs = Math.max(0, entry.rawMs - entry.soloMs - entry.barrierLimitingMs);
    entry.slackToNextSiblingMs = entry.barrierLimitingMs > 0 ? (minSlack.get(entry.phase) ?? 0) : 0;
  }

  return {
    turn: log.turn,
    tier: cadenceTier(log.turn),
    wallMs: log.durationMs,
    coveredMs,
    phases,
  };
}

function deltaFromBase(baseMs: number, input: PhaseReductionInput): number {
  const safeBase = Math.max(0, baseMs);
  if (safeBase === 0) return 0;
  if (input.savedMs !== undefined && Number.isFinite(input.savedMs)) {
    return clamp(input.savedMs, 0, safeBase);
  }
  if (input.scaleFactor !== undefined && Number.isFinite(input.scaleFactor)) {
    return clamp(safeBase * (1 - input.scaleFactor), 0, safeBase);
  }
  return 0;
}

function computePhaseDurationSavings(
  intervalsByName: ReadonlyMap<string, PhaseInterval>,
  reductions: ReadonlyArray<PhaseReductionInput>
): Map<string, number> {
  const phaseLevelMax = new Map<string, number>();
  const substepMax = new Map<string, Map<string, number>>();

  for (const reduction of reductions) {
    if (reduction.overlapWith) continue;
    const iv = intervalsByName.get(reduction.phase);
    if (!iv) continue;

    const substepEntry = reduction.substep ? iv.status.substeps?.[reduction.substep] : undefined;
    const hasSubstepMs = substepEntry !== undefined && Number.isFinite(substepEntry.ms);

    if (reduction.substep && hasSubstepMs) {
      const saved = deltaFromBase(substepEntry.ms, reduction);
      let bySubstep = substepMax.get(reduction.phase);
      if (!bySubstep) {
        bySubstep = new Map();
        substepMax.set(reduction.phase, bySubstep);
      }
      const prev = bySubstep.get(reduction.substep) ?? 0;
      if (saved > prev) bySubstep.set(reduction.substep, saved);
    } else {
      const saved = deltaFromBase(iv.rawMs, reduction);
      const prev = phaseLevelMax.get(reduction.phase) ?? 0;
      if (saved > prev) phaseLevelMax.set(reduction.phase, saved);
    }
  }

  const out = new Map<string, number>();
  const affected = new Set([...phaseLevelMax.keys(), ...substepMax.keys()]);
  for (const phase of affected) {
    const iv = intervalsByName.get(phase);
    if (!iv) continue;
    const phaseSaved = phaseLevelMax.get(phase) ?? 0;
    const bySubstep = substepMax.get(phase);
    let substepSum = 0;
    if (bySubstep) {
      for (const value of bySubstep.values()) substepSum += value;
    }
    // Use the larger of phase-level or summed distinct-substep savings,
    // capped at the phase's raw wall time so savings cannot be double-counted.
    out.set(phase, clamp(Math.max(phaseSaved, substepSum), 0, iv.rawMs));
  }
  return out;
}

function summarizeTier(rows: TurnReductionProjection[]): TierReductionStats {
  const baseline = rows.map((r) => r.baselineWallMs);
  const projected = rows.map((r) => r.projectedWallMs);
  const solo = rows.map((r) => r.soloLowerBoundSavedMs);
  const barrier = rows.map((r) => r.barrierProjectedSavedMs);
  const pct = rows.map((r) => r.pctReduction);
  return {
    turns: rows.length,
    meanBaselineWallMs: mean(baseline),
    medianBaselineWallMs: median(baseline),
    meanProjectedWallMs: mean(projected),
    medianProjectedWallMs: median(projected),
    meanSoloSavedMs: mean(solo),
    medianSoloSavedMs: median(solo),
    meanBarrierSavedMs: mean(barrier),
    medianBarrierSavedMs: median(barrier),
    meanPctReduction: mean(pct),
    medianPctReduction: median(pct),
  };
}

/**
 * Project solo lower-bound and barrier-aware wall-clock savings across turns
 * for a set of phase/substep reductions and optional concurrency overlaps.
 */
export function projectTurnTimeReduction(
  logs: ReadonlyArray<TurnLogLike>,
  reductions: ReadonlyArray<PhaseReductionInput>
): TurnTimeProjectionSummary {
  const turnRows: TurnReductionProjection[] = [];

  for (const log of logs) {
    const { t0, t1, intervals } = completedIntervals(log);
    const criticality = analyzePhaseCriticality(log);
    const byName = new Map(intervals.map((iv) => [iv.name, iv]));
    const durationSavings = computePhaseDurationSavings(byName, reductions);

    const baselineCovered = unionCoveredMs(intervals, t0, t1);
    const shrunkIntervals = intervals.map((iv) => {
      const saved = durationSavings.get(iv.name) ?? 0;
      const newEnd = Math.max(iv.a, iv.b - saved);
      return { name: iv.name, a: iv.a, b: newEnd };
    });
    const shrunkCovered = unionCoveredMs(shrunkIntervals, t0, t1);
    const waveUnionSavedMs = Math.max(0, baselineCovered - shrunkCovered);

    let soloLowerBoundSavedMs = 0;
    const perPhaseSavedMs: Record<string, number> = {};
    for (const [phase, saved] of durationSavings) {
      perPhaseSavedMs[phase] = saved;
      const phaseCrit = criticality.phases[phase];
      if (phaseCrit) {
        soloLowerBoundSavedMs += Math.min(phaseCrit.soloMs, saved);
      }
    }

    const overlapUsed = new Set<string>();
    const targetCapacityUsed = new Map<string, number>();
    let overlapSavedMs = 0;
    for (const reduction of reductions) {
      if (!reduction.overlapWith) continue;
      if (overlapUsed.has(reduction.phase)) continue;
      const phaseIv = byName.get(reduction.phase);
      const targetIv = byName.get(reduction.overlapWith);
      if (!phaseIv || !targetIv || phaseIv.name === targetIv.name) continue;
      // Only treat phases that finish after the target starts as overlap candidates.
      const phaseEffective = Math.max(0, phaseIv.rawMs - (durationSavings.get(phaseIv.name) ?? 0));
      const targetEffective = Math.max(
        0,
        targetIv.rawMs - (durationSavings.get(targetIv.name) ?? 0)
      );
      if (phaseEffective <= 0 || targetEffective <= 0) continue;

      const existingOverlap = Math.max(
        0,
        Math.min(phaseIv.b, targetIv.b) - Math.max(phaseIv.a, targetIv.a)
      );
      const unoverlappedPhase = Math.max(0, phaseEffective - existingOverlap);
      const usedCapacity = targetCapacityUsed.get(targetIv.name) ?? existingOverlap;
      const availableCapacity = Math.max(0, targetEffective - usedCapacity);
      const saved =
        phaseIv.a >= targetIv.b
          ? Math.min(phaseEffective, availableCapacity)
          : Math.min(unoverlappedPhase, availableCapacity);
      if (saved <= 0) continue;
      overlapUsed.add(phaseIv.name);
      targetCapacityUsed.set(targetIv.name, usedCapacity + saved);
      overlapSavedMs += saved;
      perPhaseSavedMs[phaseIv.name] = Math.min(
        phaseIv.rawMs,
        (perPhaseSavedMs[phaseIv.name] ?? 0) + saved
      );
    }

    const baselineWallMs = Math.max(0, log.durationMs);
    const barrierProjectedSavedMs = clamp(waveUnionSavedMs + overlapSavedMs, 0, baselineWallMs);
    const boundedSolo = Math.min(soloLowerBoundSavedMs, barrierProjectedSavedMs);
    const projectedWallMs = Math.max(0, baselineWallMs - barrierProjectedSavedMs);
    const pctReduction = baselineWallMs > 0 ? (barrierProjectedSavedMs / baselineWallMs) * 100 : 0;

    turnRows.push({
      turn: log.turn,
      tier: cadenceTier(log.turn),
      baselineWallMs,
      projectedWallMs,
      soloLowerBoundSavedMs: boundedSolo,
      barrierProjectedSavedMs,
      overlapSavedMs,
      pctReduction,
      perPhaseSavedMs,
    });
  }

  const tiers: CadenceTier[] = ["quiet", "nppAction", "fundRebalance"];
  const byTier = Object.fromEntries(
    tiers.map((tier) => [tier, summarizeTier(turnRows.filter((row) => row.tier === tier))])
  ) as Record<CadenceTier, TierReductionStats>;

  return {
    reductions: [...reductions],
    overall: summarizeTier(turnRows),
    byTier,
    turns: turnRows,
  };
}

function fmtNum(value: number, digits = 0): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "0";
}

function fmtDelta(baseline: number, candidate: number, digits = 0): string {
  const diff = candidate - baseline;
  const sign = diff > 0 ? "+" : "";
  if (baseline === 0) return `${sign}${fmtNum(diff, digits)}`;
  const pct = (diff / baseline) * 100;
  return `${sign}${fmtNum(diff, digits)} (${sign}${fmtNum(pct, 1)}%)`;
}

function fmtMb(bytes: number): string {
  return fmtNum(bytes / 1_048_576, 2) + " MiB";
}

/**
 * Format a proof receipt into concise PR-ready Markdown tables.
 */
export function formatProofSummaryMarkdown(receipt: ProofReceiptLike): string {
  const target = receipt.targetSubstep
    ? `${receipt.targetPhase}.${receipt.targetSubstep}`
    : receipt.targetPhase;
  const lines: string[] = [
    `### Turn Proof: \`${receipt.slice}\` (\`${target}\`)`,
    "",
    `- Mode: \`${receipt.mode}\``,
    `- Parity: **${receipt.parityOk ? "PASS" : "FAIL"}**`,
    `- Timing pairs: ${receipt.pairs} (latency adjustment: ${fmtNum(receipt.latencyMs, 1)} ms/round-trip)`,
    "",
    "| Metric | Baseline | Candidate | Delta |",
    "| --- | ---: | ---: | ---: |",
    `| Round trips | ${fmtNum(receipt.baseline.roundTrips)} | ${fmtNum(receipt.candidate.roundTrips)} | ${fmtDelta(receipt.baseline.roundTrips, receipt.candidate.roundTrips)} |`,
    `| Docs returned | ${fmtNum(receipt.baseline.documents)} | ${fmtNum(receipt.candidate.documents)} | ${fmtDelta(receipt.baseline.documents, receipt.candidate.documents)} |`,
    `| BSON returned | ${fmtMb(receipt.baseline.bytes)} | ${fmtMb(receipt.candidate.bytes)} | ${fmtDelta(receipt.baseline.bytes / 1_048_576, receipt.candidate.bytes / 1_048_576, 2)} |`,
    `| Write commands | ${fmtNum(receipt.baseline.writeCommands)} | ${fmtNum(receipt.candidate.writeCommands)} | ${fmtDelta(receipt.baseline.writeCommands, receipt.candidate.writeCommands)} |`,
    `| Docs written | ${fmtNum(receipt.baseline.documentsWritten)} | ${fmtNum(receipt.candidate.documentsWritten)} | ${fmtDelta(receipt.baseline.documentsWritten, receipt.candidate.documentsWritten)} |`,
    `| Write bytes | ${fmtMb(receipt.baseline.writeBytes)} | ${fmtMb(receipt.candidate.writeBytes)} | ${fmtDelta(receipt.baseline.writeBytes / 1_048_576, receipt.candidate.writeBytes / 1_048_576, 2)} |`,
    `| Median wall ms | ${fmtNum(receipt.baseline.medianWallMs, 1)} | ${fmtNum(receipt.candidate.medianWallMs, 1)} | ${fmtDelta(receipt.baseline.medianWallMs, receipt.candidate.medianWallMs, 1)} |`,
    `| Median thread CPU ms | ${fmtNum(receipt.baseline.medianThreadCpuMs, 1)} | ${fmtNum(receipt.candidate.medianThreadCpuMs, 1)} | ${fmtDelta(receipt.baseline.medianThreadCpuMs, receipt.candidate.medianThreadCpuMs, 1)} |`,
    `| Latency-adj wall ms | ${fmtNum(receipt.baseline.medianLatencyAdjustedWallMs, 1)} | ${fmtNum(receipt.candidate.medianLatencyAdjustedWallMs, 1)} | ${fmtDelta(receipt.baseline.medianLatencyAdjustedWallMs, receipt.candidate.medianLatencyAdjustedWallMs, 1)} |`,
    `| Peak RSS | ${fmtMb(receipt.baseline.rssPeakBytes)} | ${fmtMb(receipt.candidate.rssPeakBytes)} | ${fmtDelta(receipt.baseline.rssPeakBytes / 1_048_576, receipt.candidate.rssPeakBytes / 1_048_576, 2)} |`,
  ];

  if (receipt.baselineExplain?.length || receipt.candidateExplain?.length) {
    lines.push("", "#### Query Plans", "");
    lines.push(
      "| Query | Baseline Stage | Baseline Docs/Keys | Candidate Stage | Candidate Docs/Keys |"
    );
    lines.push("| --- | --- | ---: | --- | ---: |");
    const baseMap = new Map((receipt.baselineExplain ?? []).map((q) => [q.name, q]));
    const candMap = new Map((receipt.candidateExplain ?? []).map((q) => [q.name, q]));
    const names = [...new Set([...baseMap.keys(), ...candMap.keys()])];
    for (const name of names) {
      const b = baseMap.get(name);
      const c = candMap.get(name);
      const bStage = b ? `${b.winningPlanStage}${b.hasCollscan ? " (COLLSCAN)" : ""}` : "n/a";
      const cStage = c ? `${c.winningPlanStage}${c.hasCollscan ? " (COLLSCAN)" : ""}` : "n/a";
      const bRatio = b ? `${b.totalDocsExamined}/${b.totalKeysExamined}` : "n/a";
      const cRatio = c ? `${c.totalDocsExamined}/${c.totalKeysExamined}` : "n/a";
      lines.push(`| ${name} | ${bStage} | ${bRatio} | ${cStage} | ${cRatio} |`);
    }
  }

  if (receipt.projection && receipt.projection.overall.turns > 0) {
    const p = receipt.projection;
    lines.push("", "#### Projected Turn Time Impact", "");
    lines.push(
      "| Tier | Turns | Baseline Med ms | Projected Med ms | Solo Saved Med ms | Barrier Saved Med ms | Mean Reduction |"
    );
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    lines.push(
      `| all | ${p.overall.turns} | ${fmtNum(p.overall.medianBaselineWallMs)} | ${fmtNum(p.overall.medianProjectedWallMs)} | ${fmtNum(p.overall.medianSoloSavedMs)} | ${fmtNum(p.overall.medianBarrierSavedMs)} | ${fmtNum(p.overall.meanPctReduction, 1)}% |`
    );
    for (const tier of ["quiet", "nppAction", "fundRebalance"] as const) {
      const t = p.byTier[tier];
      if (t.turns === 0) continue;
      lines.push(
        `| ${tier} | ${t.turns} | ${fmtNum(t.medianBaselineWallMs)} | ${fmtNum(t.medianProjectedWallMs)} | ${fmtNum(t.medianSoloSavedMs)} | ${fmtNum(t.medianBarrierSavedMs)} | ${fmtNum(t.meanPctReduction, 1)}% |`
      );
    }
  }

  return lines.join("\n");
}
