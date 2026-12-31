/** What a quick check asks, how it compares two solved markets, and what it may conclude. Pure. */
import { z } from "zod";
import type { SolvedMarket } from "../marketSolve";
import { marketChangeSchema, type MarketChange } from "./marketChangeRules";
import { fillOf, type MarketSummary } from "./marketSummaryRules";
import { parseWorld } from "./specRules";

const name = z.string().min(1).max(200);

export const quickSpecSchema = z
  .object({
    /** One sentence: what the change does and why it should help. */
    question: z.string().min(10).max(500),
    currentRef: name.default("origin/development"),
    proposedRef: name.optional(),
    /** gameConfig values the proposal switches on. */
    config: z
      .record(z.string().min(1).max(100), z.union([z.number(), z.boolean(), z.string()]))
      .default({}),
    /** A what-if on the market itself, for an idea with no code yet. */
    change: marketChangeSchema.optional(),
    claims: z
      .array(
        z
          .object({
            metric: z.string().max(80),
            direction: z.enum(["up", "down"]),
            atLeast: z.number().min(0).max(10),
          })
          .strict()
      )
      .max(12)
      .default([]),
    worlds: z
      .array(
        z
          .string()
          .max(40)
          .refine((world) => parseWorld(world) !== null, "Not a known world")
      )
      .min(1)
      .max(4)
      .default(["live", "2027-default"]),
    /** Turns the ceilings average over. Stock on hand is spread across them. */
    horizon: z.number().int().min(1).max(1000).default(24),
    /** Also push the market to extremes and look for a broken rule. Skipped on live unless asked. */
    stress: z.boolean().optional(),
  })
  .strict()
  .refine(
    (spec) =>
      spec.proposedRef ||
      spec.change ||
      Object.keys(spec.config).length > 0 ||
      spec.claims.length === 0,
    { message: "A claim needs something that changes: proposedRef, config or change" }
  );

export type QuickSpec = z.infer<typeof quickSpecSchema>;

/** Same idea as the full proof: a hair's difference in cash shows how far the solver wanders. */
export const nudged = (change: MarketChange | undefined, by: number): MarketChange => ({
  ...change,
  householdCash: (change?.householdCash ?? 1) * (1 + by),
});

/** Extremes a rule must survive. None of them is a balance suggestion. */
export function stresses(change: MarketChange | undefined): MarketChange[] {
  const cash = change?.householdCash ?? 1;
  return [
    { ...change, householdCash: cash * 0.01 },
    { ...change, householdCash: cash * 100 },
    { ...change, inputUse: { ...change?.inputUse, energy: 10, steel: 10 } },
    { ...change, outsideOrders: { ...change?.outsideOrders, food: 100, steel: 100 } },
  ];
}

export function quickFigures(summary: MarketSummary): Record<string, number> {
  const figures: Record<string, number> = {
    "level.revenue": summary.revenue,
    "level.wages": summary.wages,
    "share.margin": summary.revenue > 0 ? summary.profit / summary.revenue : 0,
    "share.capacityUsed": summary.capacityUsed,
    "share.householdFill": summary.householdFill,
    "share.averageFill": summary.averageFill,
    "share.goodsShort": summary.goodsShort,
  };
  for (const [good, row] of Object.entries(summary.goods)) {
    figures[`share.fill:${good}`] = fillOf(row);
    if (row.price !== null) figures[`level.price:${good}`] = row.price;
  }
  return figures;
}

export interface QuickEffect {
  metric: string;
  current: number;
  proposed: number;
  /** In percent of current for a level, in points for a share, both as fractions. */
  effect: number;
  /** How far the same rules move when wallets change by a hair. */
  noise: number;
  clear: boolean;
}

const mean = (values: readonly number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
const spread = (values: readonly number[]) => Math.max(...values) - Math.min(...values);
/** Smaller than anyone could notice, whatever the noise. */
const NOTICEABLE = 5e-4;

export function quickEffects(
  current: readonly SolvedMarket[],
  proposed: readonly SolvedMarket[]
): QuickEffect[] {
  const before = current.map((row) => quickFigures(row.summary));
  const after = proposed.map((row) => quickFigures(row.summary));
  return Object.keys(before[0]).flatMap((metric): QuickEffect[] => {
    const a = before.map((row) => row[metric]);
    const b = after.map((row) => row[metric]);
    if (![...a, ...b].every(Number.isFinite)) return [];
    const scale = metric.startsWith("level.") ? Math.abs(mean(a)) || 1 : 1;
    const effect = (mean(b) - mean(a)) / scale;
    const noise = Math.max(spread(a), spread(b)) / scale;
    return [
      {
        metric,
        current: mean(a),
        proposed: mean(b),
        effect,
        noise,
        clear: Math.abs(effect) > Math.max(NOTICEABLE, 2 * noise),
      },
    ];
  });
}

export type QuickCall = "impossible" | "likely" | "unlikely" | "no clear effect";

/**
 * "Impossible" is a proof: the claim needs more than the ceiling allows. The other
 * answers describe one solved turn and are never called proven.
 */
export function callClaim(
  claim: QuickSpec["claims"][number],
  effects: readonly QuickEffect[],
  proposed: SolvedMarket
): { call: QuickCall; why: string } {
  const row = effects.find((effect) => effect.metric === claim.metric);
  if (!row) return { call: "no clear effect", why: "This figure is not measured by a quick check" };
  const ceiling = proposed.limits;
  if (
    claim.metric === "share.capacityUsed" &&
    claim.direction === "up" &&
    ceiling &&
    row.current + claim.atLeast > ceiling.mostCapacityRun
  )
    return {
      call: "impossible",
      why: `Plants cannot average more than ${(100 * ceiling.mostCapacityRun).toFixed(1)}% over ${ceiling.horizon} turns`,
    };
  if (!row.clear) return { call: "no clear effect", why: "Within the solver's own wobble" };
  const toward = claim.direction === "up" ? row.effect : -row.effect;
  return toward >= claim.atLeast
    ? { call: "likely", why: "The first turn already moves that far" }
    : {
        call: "unlikely",
        why: toward > 0 ? "Right direction, too small in the first turn" : "It moves the other way",
      };
}
