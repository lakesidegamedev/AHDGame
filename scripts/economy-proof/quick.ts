/**
 * Quick check: solves one saved market turn with the old rules and the new ones,
 * proves what the economy could deliver at most, and looks for broken rules.
 *
 *   npm run economy:quick -- <spec.json>
 */
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { cpus, loadavg } from "node:os";
import path from "node:path";
import type { MongoClient } from "mongodb";
import type { SolvedMarket } from "./marketSolve";
import { availableGigabytes, connectLocal, ensureWorld, runWorker, type WorldStamp } from "./prove";
import { lessonsFor } from "./lessons";
import { quickReport, type QuickWorld } from "./rules/quickReportRules";
import { callClaim, nudged, quickEffects, quickSpecSchema, stresses } from "./rules/quickRules";
import type { MarketChange } from "./rules/marketChangeRules";
import { laneCount } from "./rules/specRules";
import { checkout, folder, quickKey, readJson, resolveCommit, seedKey, writeJson } from "./store";
import { cloneWorld } from "./worlds";
import type { CaptureOutput, SolveOutput } from "./worker";

const NUDGE = 1e-4;
const KEEP_DAYS = 14;

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);

/** Saved market turns are large, so ones nobody has used for two weeks are dropped. */
function tidy(directory: string) {
  for (const name of readdirSync(directory)) {
    const file = path.join(directory, name);
    if (Date.now() - statSync(file).mtimeMs > KEEP_DAYS * 86_400_000) rmSync(file, { force: true });
  }
}

/** Plays the world up to its next market once per world, version and settings, then reuses it. */
export async function savedMarket(
  client: MongoClient,
  world: { database: string; stamp: WorldStamp },
  commit: string,
  source: string,
  config: Record<string, unknown>,
  horizon: number,
  /** Turns in a row to play. The later ones show how money moves between markets. */
  markets = 1
): Promise<{ file: string; key: string; output: CaptureOutput }> {
  const directory = folder("markets");
  const key = digest({
    world: world.stamp.id,
    commit,
    config,
    horizon,
    markets,
    method: quickKey(),
  });
  const file = path.join(directory, `${key}.turn`);
  if (!existsSync(file)) {
    tidy(directory);
    const database = `econproof_run_${randomUUID().slice(0, 12)}`;
    const out = `${file}.${process.pid}`;
    try {
      await cloneWorld(client, world.database, database);
      await runWorker(
        source,
        { kind: "capture", database, out, config, horizon, markets },
        path.join(folder("logs"), `market-${key}.log`)
      );
      renameSync(`${out}.json`, `${file}.json`);
      renameSync(out, file);
    } finally {
      rmSync(out, { force: true });
      await client.db(database).dropDatabase();
    }
  }
  return { file, key, output: readJson<CaptureOutput>(`${file}.json`)! };
}

/** Solves one saved market several ways, spread over as many processes as the machine can spare. */
async function solveAll(
  source: string,
  commit: string,
  market: { file: string; key: string },
  changes: readonly MarketChange[],
  horizon: number
): Promise<SolvedMarket[]> {
  const key = digest({ market: market.key, commit, changes, horizon, method: quickKey() });
  const file = path.join(folder("markets"), `${key}.solved.json`);
  if (!existsSync(file)) {
    const lanes = Math.min(
      changes.length,
      laneCount(availableGigabytes(), cpus().length, loadavg()[0], 3)
    );
    const parts = await Promise.all(
      Array.from({ length: lanes }, async (_, lane) => {
        const out = `${file}.${process.pid}.${lane}`;
        const mine = changes.filter((_change, i) => i % lanes === lane);
        await runWorker(
          source,
          { kind: "solve", turnFile: market.file, changes: mine, horizon, out },
          path.join(folder("logs"), `solve-${key}-${lane}.log`)
        );
        const { solved } = readJson<SolveOutput>(out)!;
        rmSync(out, { force: true });
        return solved;
      })
    );
    writeJson(
      file,
      changes.map((_, i) => parts[i % lanes][Math.floor(i / lanes)])
    );
  }
  return readJson<SolvedMarket[]>(file)!;
}

export async function quickCheck(input: unknown, say: (message: string) => void = () => {}) {
  const spec = quickSpecSchema.parse(input);
  const started = Date.now();
  const commits = {
    current: resolveCommit(spec.currentRef),
    proposed: resolveCommit(spec.proposedRef ?? spec.currentRef),
  };
  const sources = { current: checkout(commits.current), proposed: checkout(commits.proposed) };
  const changed =
    commits.current !== commits.proposed || !!spec.change || Object.keys(spec.config).length > 0;
  const client = await connectLocal();
  try {
    const worlds: QuickWorld[] = [];
    for (const world of spec.worlds) {
      say(`Preparing ${world}`);
      const small = [nudged(undefined, NUDGE), nudged(undefined, -NUDGE)].slice(
        0,
        world === "live" ? 1 : 2
      );
      const before = await ensureWorld(client, world, commits.current, sources.current);
      const checkCurrent = async () => {
        const base = await savedMarket(
          client,
          before,
          commits.current,
          sources.current,
          {},
          spec.horizon
        );
        const wobble = changed
          ? await solveAll(sources.current, commits.current, base, small, 0)
          : [];
        return { base, runs: [base.output as SolvedMarket, ...wobble] };
      };
      const checkProposed = async () => {
        const sameSeed = seedKey(commits.proposed) === seedKey(commits.current);
        const start = sameSeed
          ? before
          : await ensureWorld(client, world, commits.proposed, sources.proposed);
        const market = await savedMarket(
          client,
          start,
          commits.proposed,
          sources.proposed,
          spec.config,
          spec.horizon
        );
        const own = spec.change ? [spec.change] : [];
        const nudges = small.map((_, i) => nudged(spec.change, i === 0 ? NUDGE : -NUDGE));
        const extreme = (spec.stress ?? world !== "live") ? stresses(spec.change) : [];
        const solved = await solveAll(
          sources.proposed,
          commits.proposed,
          market,
          [...own, ...nudges, ...extreme],
          spec.change ? spec.horizon : 0
        );
        const plain = solved.slice(0, own.length + nudges.length);
        return {
          runs: spec.change ? plain : [market.output, ...plain],
          extremes: solved.slice(plain.length),
        };
      };
      say(`Solving ${world}`);
      // A what-if starts from the very market the current rules save, so that comes first.
      const together =
        (commits.current !== commits.proposed || Object.keys(spec.config).length > 0) &&
        availableGigabytes() > 22;
      const first = checkCurrent();
      if (!together) await first;
      const second = changed ? checkProposed() : null;
      const [{ base, runs: current }, other] = await Promise.all([first, second]);
      const proposed = other?.runs ?? current;
      const extremes = other?.extremes ?? [];
      const effects = changed ? quickEffects(current, proposed) : [];
      worlds.push({
        world,
        turn: base.output.turn,
        capturedAt: before.stamp.capturedAt,
        before: base.output.limits!,
        after: proposed[0].limits!,
        summary: proposed[0].summary,
        effects,
        claims: spec.claims.map((claim) => ({
          ...claim,
          ...callClaim(claim, effects, proposed[0]),
        })),
        faults: [...new Set([...proposed, ...extremes].flatMap((row) => row.faults))],
        extremes: extremes.length,
      });
    }
    const result = {
      question: spec.question,
      changed,
      commits,
      worlds,
      lessons: lessonsFor(spec.claims.map((claim) => claim.metric)),
      seconds: Math.round((Date.now() - started) / 1000),
    };
    return { result, report: quickReport(result) };
  } finally {
    await client.close();
  }
}

async function main() {
  const [request, directory] = process.argv.slice(2);
  if (!request) throw new Error("Usage: npm run economy:quick -- <spec.json>");
  const state = directory ? path.join(directory, "state.json") : null;
  const say = (message: string) => {
    if (state) writeJson(state, { status: "running", message, pid: process.pid, at: new Date() });
    console.error(message);
  };
  try {
    const { result, report } = await quickCheck(JSON.parse(readFileSync(request, "utf8")), say);
    if (directory) {
      writeJson(path.join(directory, "result.json"), result);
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
