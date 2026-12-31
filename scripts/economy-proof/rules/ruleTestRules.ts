/** Judges how a game rule reacts to a shock, on its own and against another version. Pure. */
import { z } from "zod";

const ref = z.string().min(1).max(200);
const dotted = z.string().min(1).max(120);

export const ruleTestSchema = z
  .object({
    /** File holding the rule, such as src/lib/budget/rules/inflationRegimeV2.ts. */
    module: z
      .string()
      .max(200)
      .refine(
        (file) => file.startsWith("src/lib/") && file.endsWith(".ts") && !file.includes(".."),
        "Name a .ts file under src/lib"
      ),
    /** The exported function. It must take one object. */
    name: z.string().min(1).max(120),
    /** Version being judged: a commit, branch or a "#" and a pull request number. */
    ref: ref.default("HEAD"),
    /** Version to compare with, and its own file or name when those differ. */
    against: z
      .object({ ref: ref.default("HEAD"), module: z.string().max(200), name: z.string().max(120) })
      .partial()
      .optional(),
    /** A calm, ordinary set of inputs. */
    calm: z.record(z.string(), z.unknown()),
    /** Result to watch, such as "rate". Leave empty when the rule returns a number. */
    read: dotted.optional(),
    /** Inputs that are last turn's result, such as { previousInflation: "rate" }. */
    carry: z.record(z.string(), z.string().max(120)).default({}),
    /** Values to try for each input. Left out, every non-zero number is halved, doubled and x10. */
    tries: z.record(z.string(), z.array(z.number()).min(1).max(8)).optional(),
    /** Turns each shock lasts, and turns watched in all. */
    shockTurns: z.number().int().min(1).max(200).default(12),
    turns: z.number().int().min(1).max(400).default(48),
    /**
     * Real history to roll the rule along. One SELECT giving `who`, `turn`, `actual`
     * and one column per input. The rule sees its own last answer, never the real one.
     */
    history: z.string().min(1).max(8000).optional(),
  })
  .strict();
export type RuleTest = z.infer<typeof ruleTestSchema>;

export interface Case {
  input: string;
  value: number;
}

export function casesOf(test: Pick<RuleTest, "calm" | "tries" | "carry">): Case[] {
  if (test.tries)
    return Object.entries(test.tries).flatMap(([input, values]) =>
      values.map((value) => ({ input, value }))
    );
  return Object.entries(test.calm).flatMap(([input, value]) =>
    typeof value === "number" && value !== 0 && !(input in test.carry)
      ? [0.5, 2, 10].map((by) => ({ input, value: value * by }))
      : []
  );
}

export interface Reaction {
  /** Furthest the result got from its calm path, and when. */
  furthest: number;
  atTurn: number;
  peak: number;
  low: number;
  end: number;
  problems: string[];
}

export function reactionOf(
  calm: readonly number[],
  shocked: readonly number[],
  shockTurns: number
): Reaction {
  const problems: string[] = [];
  if (![...calm, ...shocked].every(Number.isFinite)) {
    return { furthest: NaN, atTurn: 0, peak: NaN, low: NaN, end: NaN, problems: ["not a number"] };
  }
  const gaps = shocked.map((value, i) => value - calm[i]);
  let at = 0;
  gaps.forEach((gap, i) => {
    if (Math.abs(gap) > Math.abs(gaps[at])) at = i;
  });
  const furthest = gaps[at];
  const last = Math.abs(gaps[gaps.length - 1]);
  const watched = shocked.length - shockTurns;
  if (watched >= shockTurns && furthest !== 0 && last > 0.25 * Math.abs(furthest))
    problems.push(`has not settled ${watched} turns after the shock ended`);
  return {
    furthest,
    atTurn: at + 1,
    peak: Math.max(...shocked),
    low: Math.min(...shocked),
    end: shocked[shocked.length - 1],
    problems,
  };
}

/** A version that reacts this many times harder than the other needs a reason. */
export const MUCH_STRONGER = 2;

export function compareReactions(judged: Reaction, other: Reaction): string[] {
  const mine = Math.abs(judged.furthest);
  const theirs = Math.abs(other.furthest);
  if (!(mine > 0) || !Number.isFinite(mine) || !Number.isFinite(theirs)) return [];
  if (theirs < mine * 1e-6) return ["reacts where the other version does not"];
  const times = mine / theirs;
  return times >= MUCH_STRONGER ? [`reacts ${times.toFixed(1)} times as hard`] : [];
}

export interface Track {
  who: string;
  rows: { turn: number; actual: number | null; judged: number; other: number | null }[];
}

const middle = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

/** Typical value per turn over everyone who has a real figure that turn. */
export function middleTrack(tracks: readonly Track[]) {
  const turns = new Map<number, Track["rows"]>();
  for (const track of tracks)
    for (const row of track.rows)
      if (row.actual !== null) turns.set(row.turn, [...(turns.get(row.turn) ?? []), row]);
  return [...turns]
    .sort(([a], [b]) => a - b)
    .map(([turn, rows]) => {
      const other = rows.flatMap((row) => (row.other === null ? [] : [row.other]));
      return {
        turn,
        actual: middle(rows.map((row) => row.actual!)),
        judged: middle(rows.map((row) => row.judged)),
        other: other.length ? middle(other) : null,
      };
    });
}
