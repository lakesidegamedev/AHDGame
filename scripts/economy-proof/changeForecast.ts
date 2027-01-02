/**
 * What a change would do, before anybody plays it: the real market rules carried forward
 * twice from the same world, with the change and without it.
 *
 *   npm run economy:change -- '{"change": {"householdCash": 1.1}}'
 *   npm run economy:change -- '{"proposedRef": "my-branch", "turns": 24}'
 *
 * Forecasts are kept. When a proof plays the same change in full, they are marked against it.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import path from "node:path";
import { z } from "zod";
import { readBuilds } from "./buildOrders";
import { restoreWorld } from "./keptWorlds";
import { quickPath } from "./quickPath";
import { walkMarket } from "./pricePath";
import type { PathStep } from "./marketPath";
import { availableGigabytes, connectLocal, ensureWorld } from "./prove";
import { keepForecast, markedChanges, recordLines } from "./changeRecord";
import { effectLines, effectsOf, type ForecastTurn } from "./rules/changeRules";
import { homeLines } from "./rules/homeRules";
import { marketChangeSchema } from "./rules/marketChangeRules";
import { laneCount, parseWorld } from "./rules/specRules";
import { trustIn } from "./rules/trustRules";
import { beforeChange, checkout, resolveCommit, seedKey, writeJson } from "./store";

/**
 * Turns the game plays for real on each side, to see how money moves between markets and
 * how plants drift. A fresh world is still settling, so it needs more of them.
 */
const REAL_TURNS = { live: 2, fresh: 4 };

export const changeForecastSchema = z
  .object({
    /** Turns after the first one with the change. About half a minute each on the live world. */
    turns: z.number().int().min(0).max(48).default(12),
    /** Code without the change. Left out, it is the code the change was made on. */
    currentRef: z.string().max(200).optional(),
    /** Code with the change: a branch, a merged commit, or "#" and a pull request number. */
    proposedRef: z.string().max(200).optional(),
    /**
     * "quick" plays one real turn on each side and carries on with a small model, in minutes.
     * "full" carries on with the game's own solver, which is slower and truer. A what-if with
     * no code always runs in full.
     */
    speed: z.enum(["quick", "full"]).default("quick"),
    /** gameConfig settings the change switches on. */
    config: z.record(z.string(), z.unknown()).default({}),
    /** Full speed only: turns to play on each side first. More for a change that works between markets. */
    realTurns: z.number().int().min(1).max(8).optional(),
    /** A what-if with no code, as in economy_quick_check. */
    change: marketChangeSchema.optional(),
    /** A past live turn with a kept copy to start from, as listed by forecast_scoreboard. */
    from: z.number().int().positive().optional(),
    /** "live", or a fresh world such as "2027-default". */
    world: z
      .string()
      .max(40)
      .refine((name) => parseWorld(name) !== null, { message: "Unknown world" })
      .default("live"),
  })
  .strict()
  .refine((spec) => spec.proposedRef || spec.change || Object.keys(spec.config).length > 0, {
    message: "Say what changes: proposedRef, config or change",
  });

export async function changeForecast(input: unknown, say: (message: string) => void = () => {}) {
  const spec = changeForecastSchema.parse(input);
  const { turns, config, change } = spec;
  const proposed = resolveCommit(spec.proposedRef ?? spec.currentRef ?? "HEAD");
  const current = spec.currentRef
    ? resolveCommit(spec.currentRef)
    : spec.proposedRef
      ? beforeChange(proposed)
      : proposed;
  const live = spec.world === "live";
  const quick = spec.speed === "quick" && !change;
  if (spec.from && !live) throw new Error("Only the live world has past turns to start from");
  const client = await connectLocal();
  const past = spec.from ? `econproof_run_${randomUUID().slice(0, 12)}` : null;
  try {
    say("Preparing the world");
    const kept = past ? await restoreWorld(spec.from!, client.db(past)) : null;
    // Both start from the very same world unless the change is in how a fresh one is built.
    const builder = seedKey(proposed) === seedKey(current) ? current : proposed;
    const before = kept
      ? { database: past!, stamp: kept.stamp }
      : await ensureWorld(client, spec.world, current, checkout(current));
    const after = live ? before : await ensureWorld(client, spec.world, builder, checkout(builder));
    const orders =
      kept?.orders ?? (live ? await readBuilds() : { builds: [], readAt: before.stamp.turn });
    say("Playing the market with the change and without it");
    const walk = { turns, orders };
    const side = (commit: string) => ({ ...walk, commit, source: checkout(commit) });
    // The game never played a what-if, so then neither side may lean on turns it did play.
    const how = {
      markets: spec.realTurns ?? (live ? REAL_TURNS.live : REAL_TURNS.fresh),
      byHand: change !== undefined,
    };
    const plain = { ...side(current), ...how, config: {}, world: before };
    const changed = { ...side(proposed), ...how, config, change, world: after };
    // Both at once only when the machine has room. The same version on the same settings
    // shares one saved turn, so then the first must finish too.
    const apart =
      (proposed === current && Object.keys(config).length === 0) ||
      laneCount(availableGigabytes(), cpus().length, loadavg()[0]) < 2;
    const carry = quick ? quickPath : walkMarket;
    let without: ForecastTurn[];
    let withIt: ForecastTurn[];
    if (apart) {
      without = await carry(client, plain);
      withIt = await carry(client, changed);
    } else [without, withIt] = await Promise.all([carry(client, plain), carry(client, changed)]);
    const effects = effectsOf(without, withIt);
    // A what-if has no code or setting that a proof could ever play.
    const real = change || quick ? 1 : Math.min(how.markets, without.length);
    const kind = quick ? "quick" : "forecasts";
    if (!change)
      keepForecast(
        { world: spec.world, from: before.stamp.id, current, proposed, config },
        effects,
        real,
        quick ? undefined : { without: without as PathStep[], withIt: withIt as PathStep[] },
        kind
      );
    const marked = markedChanges(kind);
    // A change cannot vouch for itself, so a repeat of one already played leaves it out.
    const others = marked.filter((one) => one.proposed !== proposed);
    const history = others.map((one) => one.calls);
    const played = new Set(others.map((one) => one.proposed)).size;
    const trust = (metric: string, said: number) => {
      const found = trustIn({ metric, after: without.length - real, said }, history);
      return found ? `${Math.round(100 * found.right)}% of ${found.calls}` : "";
    };
    const [first, last] = [without[0].turn, without[without.length - 1].turn];
    return [
      `# What this change would do, turns ${first} to ${last}`,
      "",
      `Each figure is the gap between the market with the change and the market without it. The first ${real === 1 ? "turn is" : `${real} turns are`} played in full by the game, and the rest is forecast.`,
      "",
      ...effectLines(effects, trust),
      "",
      ...(quick ? [] : [...homeLines(without as PathStep[], withIt as PathStep[]), ""]),
      `The last column counts earlier calls of the same kind, size and distance, from ${played} ${played === 1 ? "change" : "changes"} played in full so far. Near 50% is a coin toss.`,
      "",
      ...recordLines(turns, marked),
      "",
      ...(quick
        ? [
            "This is the quick model: a first look, not proof. Trust its first three turns most. It tends to keep an effect going for longer than it lasts, and prices are its weakest part. Ask again with speed full before you lean on it.",
            "",
          ]
        : []),
      "Plants replan their runs, household money, prices, stock and sales carry over, and builds already ordered on the live world arrive. Company cash is held steady. Player choices, politics and plants nobody has ordered yet are not in it, so trust the direction and the big moves more than the exact size.",
    ].join("\n");
  } finally {
    if (past) await client.db(past).dropDatabase();
    await client.close();
  }
}

async function main() {
  const [request, directory] = process.argv.slice(2);
  if (!request) throw new Error("Usage: npm run economy:change -- <json or file>");
  const input = JSON.parse(existsSync(request) ? readFileSync(request, "utf8") : request);
  const state = directory ? path.join(directory, "state.json") : null;
  const say = (message: string) => {
    if (state) writeJson(state, { status: "running", message, pid: process.pid, at: new Date() });
  };
  try {
    const report = await changeForecast(input, say);
    if (directory) {
      writeFileSync(path.join(directory, "report.md"), report);
      writeJson(state!, { status: "done", at: new Date() });
    }
    console.log(report);
  } catch (error) {
    if (state) writeJson(state, { status: "failed", message: String(error), at: new Date() });
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename)
  main().then(
    () => process.exit(0),
    (error) => {
      console.error(error);
      process.exit(1);
    }
  );
