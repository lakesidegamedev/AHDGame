/** The shape of a proof request, and the plan of runs it turns into. Pure. */
import { z } from "zod";

const metric = z
  .string()
  .max(80)
  .refine((name) => name.startsWith("level.") || name.startsWith("share."), {
    message: "Metrics start with level. (compared in percent) or share. (compared in points)",
  });

/** Longest a fresh world may be aged before a proof starts from it. */
const MOST_AGE = 60;

/** Marks the condensed layout, where each country has a handful of regions. */
const CONDENSED = "-rp";

export interface WorldName {
  /** The world before any ageing: "live", "2027-default" or "2027-default-rp". */
  base: string;
  /** Seed preset the world is built from. Null for live. */
  preset: string | null;
  regionMode: "full" | "rp";
  /** Turns the fresh world is played under the current rules before any proof uses it. */
  age: number;
}

/** Reads "live", "2027-default", "2027-default-rp" or an aged "2027-default-rp@24". */
export function parseWorld(name: string): WorldName | null {
  if (name === "live") return { base: name, preset: null, regionMode: "full", age: 0 };
  const [base, turns, ...rest] = name.split("@");
  const regionMode = base.endsWith(CONDENSED) ? "rp" : "full";
  const preset = regionMode === "rp" ? base.slice(0, -CONDENSED.length) : base;
  // Only the 2027 seed has a condensed layout; any other would quietly build the full one.
  if (!preset.endsWith("-default") || rest.length > 0) return null;
  if (regionMode === "rp" && preset !== "2027-default") return null;
  const age = turns === undefined ? 0 : Number(turns);
  if (turns !== undefined && !(Number.isInteger(age) && age >= 1 && age <= MOST_AGE)) return null;
  return { base, preset, regionMode, age };
}

const amount = z.number().min(0).max(10);

export const proofSpecSchema = z
  .object({
    /** One sentence: what the change does and why it should help. */
    question: z.string().min(10).max(500),
    /** Code before and after. Leave both out to test a setting on one version of the code. */
    currentRef: z.string().min(1).max(200).default("origin/development"),
    proposedRef: z.string().min(1).max(200).optional(),
    /** gameConfig values the proposal switches on. */
    config: z
      .record(z.string().min(1).max(100), z.union([z.number(), z.boolean(), z.string()]))
      .default({}),
    claims: z
      .array(z.object({ metric, direction: z.enum(["up", "down"]), atLeast: amount }).strict())
      .min(1)
      .max(12),
    /** Replaces the default allowance for the same figure, or protects another one. */
    guards: z
      .array(z.object({ metric, harm: z.enum(["up", "down"]), allow: amount }).strict())
      .max(20)
      .default([]),
    /** "live", "2027-default", the condensed "2027-default-rp", or an aged "2027-default-rp@24". */
    worlds: z
      .array(
        z
          .string()
          .max(40)
          .refine((name) => parseWorld(name) !== null, {
            message: `A world is "live", a seed preset such as "2027-default", the condensed "2027-default-rp", or one aged up to ${MOST_AGE} turns such as "2027-default-rp@24"`,
          })
      )
      .min(1)
      .max(6)
      .default(["live", "2027-default"]),
    turns: z.number().int().min(5).max(24).default(6),
    repeats: z.number().int().min(2).max(8).default(3),
  })
  .strict()
  .refine((spec) => spec.proposedRef !== undefined || Object.keys(spec.config).length > 0, {
    message: "Name the proposed code (proposedRef), a setting to change (config), or both",
  });

export type ProofSpec = z.infer<typeof proofSpecSchema>;

/** Far below anything a player could notice, yet enough to reshuffle the market's path. */
export const NUDGE_SIZE = 1e-4;

export interface PlannedArm {
  world: string;
  side: "current" | "proposed";
  repeat: number;
  nudge: number;
}

export function planArms(spec: ProofSpec): PlannedArm[] {
  const arms: PlannedArm[] = [];
  // Repeats first across worlds and sides, so an early stop still compares like with like.
  for (let repeat = 0; repeat < spec.repeats; repeat++)
    for (const world of spec.worlds)
      for (const side of ["current", "proposed"] as const)
        arms.push({ world, side, repeat, nudge: repeat === 0 ? 0 : NUDGE_SIZE });
  return arms;
}

/**
 * How many runs fit at once. Memory is a hard limit. Runs are low priority, so a
 * busy machine still gets one per six cores; idle cores allow more.
 */
export function laneCount(
  freeGigabytes: number,
  cores: number,
  load: number,
  perRunGigabytes = 5
): number {
  const byMemory = Math.floor((freeGigabytes - 10) / perRunGigabytes);
  const byCores = Math.max(Math.floor(cores / 6), Math.floor((cores - load) / 2));
  return Math.max(1, Math.min(4, byMemory, byCores));
}

/** Database name for a cached world; Mongo caps names at 63 bytes. */
export function worldDatabase(world: string, key: string): string {
  const parsed = parseWorld(world);
  if (!parsed) throw new Error(`Unknown world ${world}`);
  if (!parsed.preset) return "econproof_live";
  const layout = parsed.regionMode === "rp" ? "rp" : "";
  const aged = parsed.age > 0 ? `_t${parsed.age}` : "";
  return `econproof_seed_${parsed.preset.split("-")[0]}${layout}_${key}${aged}`;
}
