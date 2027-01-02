/**
 * What a change would do, before anybody plays it: the real market rules carried forward
 * twice from the same world, with the change and without it.
 *
 *   npm run economy:change -- '{"change": {"householdCash": 1.1}}'
 *   npm run economy:change -- '{"proposedRef": "my-branch", "turns": 24}'
 *
 * Forecasts are kept. When a proof plays the same change in full, they are marked against it.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import path from "node:path";
import { z } from "zod";
import { readBuilds } from "./buildOrders";
import { walkMarket } from "./pricePath";
import type { PathStep } from "./marketPath";
import { availableGigabytes, connectLocal, ensureWorld } from "./prove";
import { keepForecast, recordLines } from "./changeRecord";
import { effectLines, effectsOf } from "./rules/changeRules";
import { marketChangeSchema } from "./rules/marketChangeRules";
import { laneCount, parseWorld } from "./rules/specRules";
import { checkout, resolveCommit, seedKey, writeJson } from "./store";

/**
 * Turns the game plays for real on each side, to see how money moves between markets and
 * how plants drift. A fresh world is still settling, so it needs more of them.
 */
const REAL_TURNS = { live: 2, fresh: 4 };

export const changeForecastSchema = z
  .object({
    /** Turns after the first one with the change. About half a minute each on the live world. */
    turns: z.number().int().min(0).max(48).default(12),
    /** Code without the change: a branch, commit or "#" and a pull request number. */
    currentRef: z.string().max(200).default("HEAD"),
    /** Code with the change. Leave out when only settings or a what-if change. */
    proposedRef: z.string().max(200).optional(),
    /** gameConfig settings the change switches on. */
    config: z.record(z.string(), z.unknown()).default({}),
    /** A what-if with no code, as in economy_quick_check. */
    change: marketChangeSchema.optional(),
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
  const current = resolveCommit(spec.currentRef);
  const proposed = resolveCommit(spec.proposedRef ?? spec.currentRef);
  const client = await connectLocal();
  try {
    say("Preparing the world");
    const live = spec.world === "live";
    // Both start from the very same world unless the change is in how a fresh one is built.
    const builder = seedKey(proposed) === seedKey(current) ? current : proposed;
    const before = await ensureWorld(client, spec.world, current, checkout(current));
    const after = live ? before : await ensureWorld(client, spec.world, builder, checkout(builder));
    const orders = live ? await readBuilds() : { builds: [], readAt: before.stamp.turn };
    say("Playing the market with the change and without it");
    const walk = { turns, orders };
    const side = (commit: string) => ({ ...walk, commit, source: checkout(commit) });
    // The game never played a what-if, so then neither side may lean on turns it did play.
    const how = {
      markets: live ? REAL_TURNS.live : REAL_TURNS.fresh,
      byHand: change !== undefined,
    };
    const plain = { ...side(current), ...how, config: {}, world: before };
    const changed = { ...side(proposed), ...how, config, change, world: after };
    // Both at once only when the machine has room. The same version on the same settings
    // shares one saved turn, so then the first must finish too.
    const apart =
      (proposed === current && Object.keys(config).length === 0) ||
      laneCount(availableGigabytes(), cpus().length, loadavg()[0]) < 2;
    let without: PathStep[];
    let withIt: PathStep[];
    if (apart) {
      without = await walkMarket(client, plain);
      withIt = await walkMarket(client, changed);
    } else
      [without, withIt] = await Promise.all([
        walkMarket(client, plain),
        walkMarket(client, changed),
      ]);
    const effects = effectsOf(without, withIt);
    // A what-if has no code or setting that a proof could ever play.
    const real = change ? 1 : Math.min(how.markets, without.length);
    if (!change)
      keepForecast(
        { world: spec.world, from: before.stamp.id, current, proposed, config },
        effects,
        real
      );
    const [first, last] = [without[0].turn, without[without.length - 1].turn];
    return [
      `# What this change would do, turns ${first} to ${last}`,
      "",
      `Each figure is the gap between the market with the change and the market without it. The first ${real === 1 ? "turn is" : `${real} turns are`} played in full by the game, and the rest is forecast.`,
      "",
      ...effectLines(effects),
      "",
      ...recordLines(turns),
      "",
      "Plants replan their runs, household money, prices, stock and sales carry over, and builds already ordered on the live world arrive. Company cash is held steady. Player choices, politics and plants nobody has ordered yet are not in it, so trust the direction and the big moves more than the exact size.",
    ].join("\n");
  } finally {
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
