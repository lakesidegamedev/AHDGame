/**
 * Where prices go next, with stock, cash and every build already ordered counted.
 *
 *   npm run economy:path -- '{"turns": 6}'
 *
 *   npm run economy:path -- '{"turns": 24, "from": 1062}'
 *
 * Each path is kept, and marked against the real game once its turns are played. A path
 * from a past turn starts from the copy kept then, so it can be marked straight away.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { MongoClient } from "mongodb";
import type { PathStep } from "./marketPath";
import { readBuilds } from "./buildOrders";
import { restoreWorld, type KeptBuilds } from "./keptWorlds";
import { connectLocal, ensureWorld, runWorker, type WorldStamp } from "./prove";
import { savedMarket } from "./quick";
import { HEADLINES } from "./rules/changeRules";
import { marketChangeSchema, type MarketChange } from "./rules/marketChangeRules";
import { growthFromBuilds, markPath, type Prices } from "./rules/pathRules";
import { runRows } from "./statistics";
import { checkout, folder, readJson, resolveCommit, writeJson } from "./store";

export const pathSchema = z
  .object({
    /** Turns to look ahead. Each takes about half a minute on the live world. */
    turns: z.number().int().min(1).max(48).default(3),
    /** Code to run: a branch, commit or "#" and a pull request number. */
    ref: z.string().max(200).default("HEAD"),
    /** gameConfig settings to try. */
    config: z.record(z.string(), z.unknown()).default({}),
    /** A what-if on the saved market, as in economy_quick_check. */
    change: marketChangeSchema.optional(),
    /** A past turn with a kept copy to start from, instead of the live world. */
    from: z.number().int().positive().optional(),
  })
  .strict();

interface KeptPath {
  id: string;
  madeAt: string;
  commit: string;
  plain: boolean;
  start: number;
  steps: PathStep[];
}

async function realPrices(from: number): Promise<Map<number, Prices>> {
  const { rows } = await runRows(
    `SELECT turn, good, max(price) AS price FROM goods
     WHERE turn >= ${Math.trunc(from)} AND price > 0 GROUP BY turn, good`
  );
  const real = new Map<number, Record<string, number>>();
  for (const [turn, good, price] of rows) {
    const prices = real.get(Number(turn)) ?? {};
    prices[String(good)] = Number(price);
    real.set(Number(turn), prices);
  }
  return real;
}

/** How earlier paths turned out. Only paths with no change in them can be marked. */
export async function markPaths() {
  const kept = readdirSync(folder("paths"))
    .map((name) => readJson<KeptPath>(path.join(folder("paths"), name))!)
    .filter((one) => one.plain)
    // Oldest first, so a later path from the same turn can stand in for an earlier one.
    .sort((a, b) => a.madeAt.localeCompare(b.madeAt));
  if (kept.length === 0) return [];
  const real = await realPrices(Math.min(...kept.map((one) => one.start)));
  return kept.flatMap((one) => {
    const start = real.get(one.start);
    if (!start) return [];
    return markPath(start, one.steps.slice(1), real).map((mark) => ({
      path: one.id,
      start: one.start,
      ahead: mark.turn - one.start,
      ...mark,
    }));
  });
}

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

export interface Walk {
  commit: string;
  source: string;
  config: Record<string, unknown>;
  change?: MarketChange;
  turns: number;
  world: { database: string; stamp: WorldStamp };
  orders: KeptBuilds;
  /** Real turns to play before the market is carried forward. */
  markets?: number;
  /** Carry it forward from the first of them, because the change was made by hand. */
  byHand?: boolean;
}

/** Plays real turns up to a market, then carries that market forward. */
export async function walkMarket(client: MongoClient, walk: Walk): Promise<PathStep[]> {
  const { commit, source, config, world, orders } = walk;
  const id = `walk-${randomUUID().slice(0, 8)}`;
  const work = path.join(folder("paths-running"), id);
  try {
    const market = await savedMarket(client, world, commit, source, config, 0, walk.markets);
    writeFileSync(`${work}.builds`, JSON.stringify(orders.builds));
    await runWorker(
      source,
      {
        kind: "path",
        turnFile: market.file,
        change: walk.change ?? null,
        turns: walk.turns,
        byHand: walk.byHand ?? false,
        buildsFile: `${work}.builds`,
        readAt: orders.readAt,
        out: `${work}.out`,
      },
      path.join(folder("logs"), `${id}.log`)
    );
    return JSON.parse(readFileSync(`${work}.out`, "utf8")) as PathStep[];
  } finally {
    for (const end of [".builds", ".out"]) rmSync(`${work}${end}`, { force: true });
  }
}

export async function pricePath(input: unknown, say: (message: string) => void = () => {}) {
  const wanted = pathSchema.parse(input);
  const started = Date.now();
  const commit = resolveCommit(wanted.ref);
  const source = checkout(commit);
  const client = await connectLocal();
  const id = `path-${randomUUID().slice(0, 8)}`;
  const past = wanted.from ? `econproof_run_${randomUUID().slice(0, 12)}` : null;
  try {
    say(wanted.from ? `Preparing turn ${wanted.from}` : "Preparing live");
    const kept = past ? await restoreWorld(wanted.from!, client.db(past)) : null;
    const world = kept
      ? { database: past!, stamp: kept.stamp }
      : await ensureWorld(client, "live", commit, source);
    const orders = kept?.orders ?? (await readBuilds());
    const { builds, readAt } = orders;
    say("Solving turn by turn");
    const { config, change, turns } = wanted;
    const walk = { commit, source, config, change, turns, world, orders };
    const steps = await walkMarket(client, walk);
    const plain = !wanted.change && Object.keys(wanted.config).length === 0;
    const saved: KeptPath = {
      id,
      madeAt: new Date().toISOString(),
      commit,
      plain,
      start: steps[0].turn,
      steps,
    };
    writeJson(path.join(folder("paths"), `${id}.json`), saved);
    const last = steps[steps.length - 1];
    const arriving = growthFromBuilds(builds, steps[0].turn, last.turn, readAt);
    const marks = await markPaths();
    const lines = Object.keys(steps[0].prices)
      .filter((good) => last.prices[good] > 0)
      .map((good) => ({ good, move: last.prices[good] / steps[0].prices[good] - 1 }))
      .sort((a, b) => Math.abs(b.move) - Math.abs(a.move))
      .map(({ good, move }) => {
        const prices = steps.map((step) => step.prices[good]?.toPrecision(5) ?? "none").join(", ");
        return `| ${good} | ${percent(move)} | ${prices} | ${percent(last.filled[good] ?? 1)} |`;
      });
    const totals = HEADLINES.filter(([metric]) => steps[0].metrics[metric] > 0).map(
      ([metric, name]) =>
        `| ${name} | ${percent(last.metrics[metric] / steps[0].metrics[metric] - 1)} | ${steps.map((step) => percent(step.metrics[metric] / steps[0].metrics[metric])).join(", ")} |`
    );
    const report = [
      `# Prices from turn ${steps[0].turn} to ${last.turn}`,
      "",
      `Plants getting bigger from builds already ordered: ${arriving.size}.`,
      "",
      "| Whole economy | Change | Each turn, with the first as 100% |",
      "| --- | --- | --- |",
      ...totals,
      "",
      "| Good | Change | Price each turn | Orders filled at the end |",
      "| --- | --- | --- | --- |",
      ...lines,
      "",
      "## How earlier paths turned out",
      "",
      ...(marks.length > 0
        ? marks
            .slice(-24)
            .map(
              (mark) =>
                `- ${mark.path}, ${mark.ahead} ahead: missed by ${(mark.miss * 100).toFixed(2)}% on average, against ${(mark.noChange * 100).toFixed(2)}% for guessing no change`
            )
        : ["No path has been marked yet."]),
      "",
      "Household and company cash is held at its opening level, and plants replan their runs",
      "the way the game does. Building work ends when the orders already placed are done. New builds, retooling, player moves and law changes after the start are not in it,",
      "so trust the first few turns most.",
    ].join("\n");
    return { id, report, steps, seconds: Math.round((Date.now() - started) / 1000) };
  } finally {
    if (past) await client.db(past).dropDatabase();
    await client.close();
  }
}

async function main() {
  const [request, directory] = process.argv.slice(2);
  const input = !request
    ? {}
    : JSON.parse(existsSync(request) ? readFileSync(request, "utf8") : request);
  const state = directory ? path.join(directory, "state.json") : null;
  const say = (message: string) => {
    if (state) writeJson(state, { status: "running", message, pid: process.pid, at: new Date() });
  };
  try {
    const { report, steps } = await pricePath(input, say);
    if (directory) {
      writeJson(path.join(directory, "result.json"), steps);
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
