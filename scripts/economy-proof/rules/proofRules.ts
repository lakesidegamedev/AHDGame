/**
 * Decides whether a balance change did what it claims. Pure.
 *
 * The market clears by iteration and never lands on one exact answer, so a
 * wallet nudge far too small to matter still reshuffles plants. A before and
 * after comparison therefore proves nothing by itself. Every proof runs the
 * current rules several times from slightly nudged wallets, measures how far
 * those runs drift apart, and only credits the change with what is left.
 *
 * Three independent questions, all of which must pass:
 * 1. Accounting. Goods and trade identities hold exactly on every turn.
 * 2. Effect. The whole 95% interval for each claim clears its stated minimum,
 *    in every world, and no protected figure can be worse than its allowance.
 * 3. Settling. Turn-to-turn movement of the effect is shrinking, and the
 *    movement still to come (geometric tail) is counted against the claim.
 */
import { mean, twoSidedPValue } from "@/lib/econometrics/rules/statistics";
import type { TurnReading } from "./types";

export interface Claim {
  metric: string;
  direction: "up" | "down";
  /** Smallest effect worth claiming: 0.02 is 2% for a level, 2 points for a share. */
  atLeast: number;
}

export interface Guard {
  metric: string;
  /** The direction that would be harm. */
  harm: "up" | "down";
  /** Largest harm accepted, in the same units as a claim. */
  allow: number;
}

export interface WorldRuns {
  world: string;
  /** The current rules: one plain run and its nudged repeats. */
  current: TurnReading[][];
  /** The proposed rules, nudged the same way. */
  proposed: TurnReading[][];
}

export type Finding = "proven" | "refuted" | "not shown";

export interface Effect {
  metric: string;
  /** Mean difference, proposed minus current, over the settled half of the window. */
  effect: number;
  /** 95% interval including movement still to come. */
  low: number;
  high: number;
  /** How far repeats of the same rules drift apart. */
  noise: number;
  settling: boolean;
}

export interface WorldVerdict {
  world: string;
  accounting: { pass: boolean; failures: string[] };
  claims: (Claim & Effect & { finding: Finding })[];
  guards: (Guard & Effect & { finding: "safe" | "harmed" | "not shown" })[];
  /** Largest movements nobody claimed or guarded, for a person to read. */
  surprises: Effect[];
}

export interface ProofVerdict {
  finding: Finding;
  reasons: string[];
  worlds: WorldVerdict[];
}

export const CONFIDENCE = 0.95;
/** Real turns stay under 1e-12. This leaves room for size without hiding a leak. */
export const ACCOUNTING_TOLERANCE = 1e-9;
/** A wallet share or a count is a plain number, judged against the current rules. */
const COMPARED_RESIDUALS = new Set(["walletsBelowZero", "brokenNumbers"]);
/** Per-turn shrink factor above which the effect is still building. */
export const SETTLING_LIMIT = 0.9;

export const DEFAULT_GUARDS: readonly Guard[] = [
  { metric: "level.revenue", harm: "down", allow: 0.02 },
  { metric: "level.wages", harm: "down", allow: 0.02 },
  { metric: "level.householdBasket", harm: "down", allow: 0.02 },
  { metric: "share.householdFill", harm: "down", allow: 0.01 },
  { metric: "share.losing", harm: "up", allow: 0.01 },
  { metric: "share.idle", harm: "up", allow: 0.01 },
];

/** Two-sided critical value of Student's t, by bisection on the shared p-value. */
export function criticalT(dof: number, confidence = CONFIDENCE): number {
  let low = 0;
  let high = 1000;
  for (let i = 0; i < 80; i++) {
    const middle = (low + high) / 2;
    if (twoSidedPValue(middle, dof) > 1 - confidence) low = middle;
    else high = middle;
  }
  return high;
}

/** Levels compare in proportion, shares in points. */
const comparable = (metric: string, value: number) =>
  metric.startsWith("level.") ? Math.log(value) : value;

function series(run: readonly TurnReading[], metric: string): number[] | null {
  const values = run.map((reading) => comparable(metric, reading.metrics[metric] ?? NaN));
  return values.length > 0 && values.every(Number.isFinite) ? values : null;
}

const variance = (values: readonly number[]) => {
  const centre = mean(values);
  return values.reduce((sum, value) => sum + (value - centre) ** 2, 0);
};

/**
 * Movement still to come after the last turn. If the effect's turn-to-turn
 * steps shrink by a factor r each turn, the rest of the path is at most
 * lastStep * r / (1 - r). Steps no larger than the noise count as settled.
 */
export function remainingMovement(
  path: readonly number[],
  noise: number
): { tail: number; settling: boolean } {
  const steps = path.slice(1).map((value, i) => Math.abs(value - path[i]));
  if (steps.length < 4) return { tail: 0, settling: false };
  const half = Math.floor(steps.length / 2);
  const early = mean(steps.slice(0, half));
  const late = mean(steps.slice(-half));
  if (late <= 2 * noise) return { tail: 0, settling: true };
  if (early <= 0) return { tail: 0, settling: false };
  const shrink = (late / early) ** (1 / (steps.length - half));
  if (shrink >= SETTLING_LIMIT) return { tail: 0, settling: false };
  return { tail: (late * shrink) / (1 - shrink), settling: true };
}

export function measureEffect(runs: WorldRuns, metric: string): Effect | null {
  const current = runs.current.map((run) => series(run, metric));
  const proposed = runs.proposed.map((run) => series(run, metric));
  if (current.some((s) => !s) || proposed.some((s) => !s)) return null;
  const before = current as number[][];
  const after = proposed as number[][];
  if (before.length < 2 || after.length < 2) return null;
  const turns = Math.min(...before.map((s) => s.length), ...after.map((s) => s.length));
  // One figure per run, so turns of the same run are never counted as separate evidence.
  const from = Math.floor(turns / 2);
  const settled = (s: readonly number[]) => mean(s.slice(from, turns));
  const x = before.map(settled);
  const y = after.map(settled);
  const dof = x.length + y.length - 2;
  const noise = Math.sqrt((variance(x) + variance(y)) / dof);
  const effect = mean(y) - mean(x);
  const path = Array.from(
    { length: turns },
    (_, t) => mean(after.map((s) => s[t])) - mean(before.map((s) => s[t]))
  );
  const { tail, settling } = remainingMovement(path, noise);
  const reach = criticalT(dof) * noise * Math.sqrt(1 / x.length + 1 / y.length);
  const drift = path[turns - 1] - effect;
  // The tail continues in the direction the effect has been moving.
  const ahead = drift + Math.sign(drift) * tail;
  return {
    metric,
    effect,
    low: effect - reach + Math.min(0, ahead),
    high: effect + reach + Math.max(0, ahead),
    noise,
    settling,
  };
}

function judgeClaim(claim: Claim, effect: Effect): Finding {
  const sign = claim.direction === "up" ? 1 : -1;
  const worst = sign > 0 ? effect.low : -effect.high;
  const best = sign > 0 ? effect.high : -effect.low;
  if (effect.settling && worst >= claim.atLeast) return "proven";
  if (effect.settling && best < claim.atLeast) return "refuted";
  return "not shown";
}

function judgeGuard(guard: Guard, effect: Effect): "safe" | "harmed" | "not shown" {
  const sign = guard.harm === "up" ? 1 : -1;
  const worst = sign > 0 ? effect.high : -effect.low;
  const best = sign > 0 ? effect.low : -effect.high;
  if (best > guard.allow) return "harmed";
  if (effect.settling && worst <= guard.allow) return "safe";
  return "not shown";
}

export function checkAccounting(runs: WorldRuns): { pass: boolean; failures: string[] } {
  const worst = (arms: readonly TurnReading[][], name: string) =>
    Math.max(0, ...arms.flatMap((run) => run.map((reading) => reading.residuals[name] ?? 0)));
  const names = new Set(
    [...runs.current, ...runs.proposed].flatMap((run) =>
      run.flatMap((reading) => Object.keys(reading.residuals))
    )
  );
  const failures: string[] = [];
  for (const name of names) {
    const after = worst(runs.proposed, name);
    const allowed = COMPARED_RESIDUALS.has(name) ? worst(runs.current, name) : 0;
    if (!(after <= allowed + ACCOUNTING_TOLERANCE)) failures.push(name);
  }
  return { pass: failures.length === 0, failures };
}

function missing(metric: string): Effect {
  return {
    metric,
    effect: NaN,
    low: -Infinity,
    high: Infinity,
    noise: NaN,
    settling: false,
  };
}

/** Unclaimed movement must clear a bar corrected for looking at every figure at once. */
function findSurprises(runs: WorldRuns, known: ReadonlySet<string>): Effect[] {
  const metrics = Object.keys(runs.current[0]?.[0]?.metrics ?? {}).filter((m) => !known.has(m));
  const dof = runs.current.length + runs.proposed.length - 2;
  if (dof < 1 || metrics.length === 0) return [];
  const bar = criticalT(dof, 1 - (1 - CONFIDENCE) / metrics.length);
  const spread = Math.sqrt(1 / runs.current.length + 1 / runs.proposed.length);
  return metrics
    .flatMap((metric) => measureEffect(runs, metric) ?? [])
    .filter((e) => Math.abs(e.effect) >= 0.01 && Math.abs(e.effect) > bar * e.noise * spread)
    .sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect))
    .slice(0, 12);
}

export function judgeProof(
  worlds: readonly WorldRuns[],
  claims: readonly Claim[],
  guards: readonly Guard[] = DEFAULT_GUARDS
): ProofVerdict {
  if (claims.length === 0) throw new Error("A proof needs at least one claim to test");
  const claimed = new Set(claims.map((claim) => claim.metric));
  const active = guards.filter((guard) => !claimed.has(guard.metric));
  const known = new Set([...claimed, ...active.map((guard) => guard.metric)]);
  const results = worlds.map((runs): WorldVerdict => {
    const effectOf = (metric: string) => measureEffect(runs, metric) ?? missing(metric);
    return {
      world: runs.world,
      accounting: checkAccounting(runs),
      claims: claims.map((claim) => {
        const effect = effectOf(claim.metric);
        return { ...claim, ...effect, finding: judgeClaim(claim, effect) };
      }),
      guards: active.map((guard) => {
        const effect = effectOf(guard.metric);
        return { ...guard, ...effect, finding: judgeGuard(guard, effect) };
      }),
      surprises: findSurprises(runs, known),
    };
  });
  const reasons: string[] = [];
  let refuted = false;
  for (const world of results) {
    if (!world.accounting.pass) {
      refuted = true;
      reasons.push(`${world.world}: accounting broke (${world.accounting.failures.join(", ")})`);
    }
    for (const claim of world.claims)
      if (claim.finding !== "proven") {
        if (claim.finding === "refuted") refuted = true;
        reasons.push(`${world.world}: ${claim.metric} ${claim.finding}`);
      }
    for (const guard of world.guards)
      if (guard.finding !== "safe") {
        if (guard.finding === "harmed") refuted = true;
        reasons.push(`${world.world}: ${guard.metric} ${guard.finding}`);
      }
  }
  if (worlds.length === 0) reasons.push("No world was run");
  return {
    finding: refuted ? "refuted" : reasons.length > 0 ? "not shown" : "proven",
    reasons,
    worlds: results,
  };
}
