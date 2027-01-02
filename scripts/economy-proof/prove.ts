/**
 * Proves or refutes an economy balance change on the live world and fresh seeds.
 *
 *   npm run economy:proof -- <spec.json>
 *
 * See README.md for the method and the shape of a spec.
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, loadavg, setPriority } from "node:os";
import path from "node:path";
import { MongoClient } from "mongodb";
import { DEFAULT_GUARDS, judgeProof, type Guard, type WorldRuns } from "./rules/proofRules";
import { averageRun, effectsOf } from "./rules/changeRules";
import { isLocalMongoUri, isProofDatabase } from "./rules/captureRules";
import { checkForecast, type ForecastRow } from "./rules/forecastRules";
import { withDerived } from "./rules/derivedRules";
import type { OutcomeDoc } from "./rules/readingRules";
import type { TurnReading } from "./rules/types";
import { renderReport, type ProofProvenance } from "./rules/reportRules";
import {
  laneCount,
  parseWorld,
  planArms,
  proofSpecSchema,
  worldDatabase,
  type PlannedArm,
  type ProofSpec,
} from "./rules/specRules";
import {
  checkout,
  engineCommand,
  folder,
  HOME,
  methodKey,
  PROOF_MONGO_URI,
  readJson,
  REPOSITORY,
  resolveCommit,
  seedKey,
  writeJson,
} from "./store";
import { readBuilds } from "./buildOrders";
import { keepAnswer } from "./changeRecord";
import { buildOrders, pullDatasets } from "./datasets";
import { keepWorld, type KeptBuilds } from "./keptWorlds";
import { captureWorld, cloneWorld } from "./worlds";
import type { ArmOutput, ProofJob } from "./worker";

export interface WorldStamp {
  world: string;
  turn: number;
  capturedAt: string;
  id: string;
}

const STAMP = "proofWorld";
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);

export async function connectLocal(): Promise<MongoClient> {
  if (!isLocalMongoUri(PROOF_MONGO_URI))
    throw new Error("PROOF_MONGO_URI must point at a database server on this machine");
  const client = await MongoClient.connect(PROOF_MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  // Expiring rows would quietly change a cached world between two proofs.
  await client.db("admin").command({ setParameter: 1, ttlMonitorEnabled: false });
  return client;
}

export function availableGigabytes(): number {
  if (!existsSync("/proc/meminfo")) return 16;
  const line = readFileSync("/proc/meminfo", "utf8")
    .split("\n")
    .find((row) => row.startsWith("MemAvailable:"));
  return Number(line?.split(" ").filter(Boolean)[1] ?? 0) / 1_048_576;
}

/** A run may use 6 GB, and the machine keeps some to spare for everything else on it. */
const ROOM_GIGABYTES = 10;
const WAIT_FOR_ROOM_MINUTES = 15;

/** Starting a run with memory short could take other programs down, so it waits or gives up. */
async function waitForRoom() {
  const until = Date.now() + WAIT_FOR_ROOM_MINUTES * 60_000;
  while (availableGigabytes() < ROOM_GIGABYTES) {
    if (Date.now() > until)
      throw new Error("The machine has been short of memory for too long. Try again later");
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
}

/** Runs one job against the engine in `source`, in its own process. */
export const runWorker = (source: string, job: ProofJob, log: string) =>
  runScript("worker.ts", source, job, log);

export async function runScript(
  script: string,
  source: string,
  job: object,
  log: string
): Promise<void> {
  await waitForRoom();
  return new Promise((resolve, reject) => {
    const output = createWriteStream(log);
    const child = spawn(
      ...engineCommand(
        path.join(REPOSITORY, "node_modules/tsx/dist/cli.mjs"),
        "--tsconfig",
        path.join(source, "tsconfig.json"),
        path.join(__dirname, script),
        JSON.stringify(job)
      ),
      {
        cwd: source,
        // Only what the engine needs. Nothing that could reach a live service is passed on.
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          PROOF_MONGO_URI,
          NODE_OPTIONS: "--max-old-space-size=6144",
        } as unknown as NodeJS.ProcessEnv,
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    // Proofs share the machine with other work and give way to it.
    if (child.pid) setPriority(child.pid, 15);
    child.stdout.pipe(output);
    child.stderr.pipe(output);
    const limit = setTimeout(() => child.kill("SIGKILL"), 60 * 60_000);
    child.on("error", reject);
    child.on("exit", (code) => {
      clearTimeout(limit);
      if (code === 0) resolve();
      else reject(new Error(`A run stopped early. Its log is ${log}`));
    });
  });
}

export async function captureLive(client: MongoClient): Promise<WorldStamp> {
  const uri = process.env.ECONOMY_PROOF_SOURCE_URI;
  if (!uri)
    throw new Error("Set ECONOMY_PROOF_SOURCE_URI to a read-only connection to capture live");
  // Compression matters: the source is often far away and its rows shrink several times over.
  const source = await MongoClient.connect(uri, {
    readPreference: "secondaryPreferred",
    compressors: ["zlib"],
  });
  try {
    const target = client.db(worldDatabase("live", ""));
    const summary = await captureWorld(
      source.db(process.env.ECONOMY_PROOF_SOURCE_DB || "a-house-divided"),
      target
    );
    const stamp: WorldStamp = {
      world: "live",
      turn: summary.turn,
      capturedAt: new Date().toISOString(),
      id: randomUUID(),
    };
    await target.collection(STAMP).insertOne({ ...stamp });
    return stamp;
  } finally {
    await source.close();
  }
}

/**
 * Keeps a past world that a backup was restored from, so forecasts can start there and be
 * marked against what then happened. Returns the turn.
 */
async function keepPast(client: MongoClient, database: string): Promise<number> {
  if (!isProofDatabase(database)) throw new Error("Restore the backup into a proof database first");
  const source = client.db(database);
  const copy = client.db(`econproof_run_${randomUUID().slice(0, 12)}`);
  try {
    const { turn } = await captureWorld(source, copy);
    const builds = [];
    for await (const order of buildOrders(source, turn)) builds.push(order);
    const stamp = { world: "live", turn, capturedAt: new Date().toISOString(), id: randomUUID() };
    const orders = { builds, readAt: turn } as unknown as KeptBuilds;
    await keepWorld(copy, { stamp, orders });
    return turn;
  } finally {
    await copy.dropDatabase();
  }
}

/** Compares runs of the current rules with turns the live world has played since the capture. */
async function readForecast(
  runs: readonly TurnReading[][],
  stamp: WorldStamp
): Promise<ForecastRow[]> {
  const uri = process.env.ECONOMY_PROOF_SOURCE_URI;
  if (!uri) return [];
  const source = await MongoClient.connect(uri, { readPreference: "secondaryPreferred" });
  try {
    const last = Math.max(...runs.flatMap((run) => run.map((reading) => reading.turn)));
    const outcomes = await source
      .db(process.env.ECONOMY_PROOF_SOURCE_DB || "a-house-divided")
      .collection<OutcomeDoc>("producerMarketOutcomes")
      .find({ turn: { $gt: stamp.turn, $lte: last } })
      .project<OutcomeDoc>({ turn: 1, clearingPrices: 1, books: 1 })
      .toArray();
    return checkForecast(runs, outcomes);
  } finally {
    await source.close();
  }
}

const readStamp = async (client: MongoClient, database: string) =>
  (await client
    .db(database)
    .collection(STAMP)
    .findOne({}, { projection: { _id: 0 } })) as WorldStamp | null;

export async function listWorlds(client: MongoClient) {
  const { databases } = await client.db("admin").admin().listDatabases({ nameOnly: true });
  const names = databases
    .map((row) => row.name)
    .filter((name) => isProofDatabase(name) && !name.startsWith("econproof_run_"));
  return Promise.all(
    names.map(async (database) => ({ database, stamp: await readStamp(client, database) }))
  );
}

/** The cached world a run starts from, built on first use. */
export async function ensureWorld(
  client: MongoClient,
  world: string,
  commit: string,
  source: string
): Promise<{ database: string; stamp: WorldStamp }> {
  const { base, preset, regionMode, age } = parseWorld(world)!;
  // An aged world also depends on the rules that aged it.
  const key = !preset ? "" : seedKey(commit) + (age > 0 ? `_${commit.slice(0, 8)}` : "");
  const database = worldDatabase(world, key);
  const cached = await readStamp(client, database);
  // A build cut short while cloning can carry the stamp of the world it was cloned from.
  if (cached?.world === world) return { database, stamp: cached };
  if (!preset) return { database, stamp: await captureLive(client) };
  const out = path.join(folder("logs"), `${database}.json`);
  const log = path.join(folder("logs"), `${database}.log`);
  if (age > 0) {
    const young = await ensureWorld(client, base, commit, source);
    await cloneWorld(client, young.database, database);
    await client.db(database).collection(STAMP).deleteMany({});
    await runWorker(source, { kind: "turns", database, turns: age, salt: "age", out }, log);
  } else {
    await client.db(database).dropDatabase();
    await runWorker(source, { kind: "seed", database, preset, regionMode, out }, log);
  }
  const state = await client
    .db(database)
    .collection("gameState")
    .findOne({ _id: "current" as never }, { projection: { currentTurn: 1 } });
  const stamp: WorldStamp = {
    world,
    turn: Number(state?.currentTurn),
    capturedAt: new Date().toISOString(),
    id: randomUUID(),
  };
  await client
    .db(database)
    .collection(STAMP)
    .insertOne({ ...stamp });
  return { database, stamp };
}

function mergeGuards(extra: readonly Guard[]): Guard[] {
  const named = new Set(extra.map((guard) => guard.metric));
  return [...DEFAULT_GUARDS.filter((guard) => !named.has(guard.metric)), ...extra];
}

export async function runProof(
  input: unknown,
  directory: string,
  say: (message: string) => void = () => {}
) {
  const spec: ProofSpec = proofSpecSchema.parse(input);
  const started = Date.now();
  const commits = {
    current: resolveCommit(spec.currentRef),
    proposed: resolveCommit(spec.proposedRef ?? spec.currentRef),
  };
  const sources = { current: checkout(commits.current), proposed: checkout(commits.proposed) };
  const client = await connectLocal();
  try {
    const worlds = new Map<string, Awaited<ReturnType<typeof ensureWorld>>>();
    const stamps: WorldStamp[] = [];
    for (const world of spec.worlds)
      for (const side of ["current", "proposed"] as const) {
        say(`Preparing ${world}`);
        // Both sides start from the very same world unless the proposal changes the seed itself.
        const builder = seedKey(commits.proposed) === seedKey(commits.current) ? "current" : side;
        const ready = await ensureWorld(client, world, commits[builder], sources[builder]);
        worlds.set(`${world}:${side}`, ready);
        if (side === "current") stamps.push(ready.stamp);
      }
    const arms = planArms(spec);
    const outputs = new Map<PlannedArm, ArmOutput>();
    const queue = [...arms];
    const method = methodKey();
    let finished = 0;
    const runArm = async (arm: PlannedArm) => {
      const world = worlds.get(`${arm.world}:${arm.side}`)!;
      const config = arm.side === "proposed" ? spec.config : {};
      const job = {
        kind: "turns" as const,
        turns: spec.turns,
        salt: `proof:${world.stamp.turn}`,
        config,
        // Each side draws its own nudges, so the two samples are independent.
        nudge: { size: arm.nudge, key: `${arm.side}-${arm.repeat}` },
      };
      // The same version on the same world gives the same evidence, so later proofs reuse it.
      const file = path.join(
        folder("arms"),
        `${digest({ job, world: world.stamp.id, commit: commits[arm.side], method })}.json`
      );
      if (!existsSync(file)) {
        const database = `econproof_run_${randomUUID().slice(0, 12)}`;
        const out = path.join(directory, `${database}.json`);
        try {
          await cloneWorld(client, world.database, database);
          // A refresh during the proof would start later runs from a different world.
          if ((await readStamp(client, database))?.id !== world.stamp.id)
            throw new Error(`The ${arm.world} world was refreshed during this proof. Run it again`);
          await runWorker(
            sources[arm.side],
            { ...job, database, out },
            path.join(directory, `${arm.world}-${arm.side}-${arm.repeat}.log`)
          );
          writeJson(file, readJson(out));
        } finally {
          rmSync(out, { force: true });
          await client.db(database).dropDatabase();
        }
      }
      outputs.set(arm, readJson<ArmOutput>(file)!);
      say(`Finished ${++finished} of ${arms.length} runs`);
    };
    const lanes = laneCount(availableGigabytes(), cpus().length, loadavg()[0]);
    const results = await Promise.allSettled(
      Array.from({ length: lanes }, async () => {
        for (let arm = queue.shift(); arm; arm = queue.shift()) await runArm(arm);
      })
    );
    for (const result of results) if (result.status === "rejected") throw result.reason;

    const pick = (world: string, side: PlannedArm["side"]) =>
      arms
        .filter((a) => a.world === world && a.side === side)
        .map((a) => outputs.get(a)!)
        .map((output) => ({ ...output, readings: output.readings.map(withDerived) }));
    const runs: WorldRuns[] = spec.worlds.map((world) => ({
      world,
      current: pick(world, "current").map((o) => o.readings),
      proposed: pick(world, "proposed").map((o) => o.readings),
    }));
    const failed = (side: PlannedArm["side"]) => [
      ...new Set(spec.worlds.flatMap((w) => pick(w, side).flatMap((o) => o.failedPhases))),
    ];
    // The played effects are the answer a forecast of the same change is marked against.
    for (const { world, current, proposed } of runs)
      keepAnswer(
        {
          world,
          from: worlds.get(`${world}:current`)!.stamp.id,
          current: commits.current,
          proposed: commits.proposed,
          config: spec.config,
        },
        effectsOf(averageRun(current), averageRun(proposed))
      );
    const verdict = judgeProof(runs, spec.claims, mergeGuards(spec.guards));
    const provenance: ProofProvenance = {
      currentCommit: commits.current,
      proposedCommit: commits.proposed,
      worlds: stamps,
      failedPhases: { current: failed("current"), proposed: failed("proposed") },
      minutes: Math.round((Date.now() - started) / 60_000),
    };
    const live = runs.find((world) => world.world === "live");
    const forecast = live
      ? await readForecast(live.current, stamps[spec.worlds.indexOf("live")])
      : [];
    const report = renderReport(spec, verdict, provenance, forecast);
    writeJson(path.join(directory, "verdict.json"), { spec, verdict, provenance, forecast });
    writeFileSync(path.join(directory, "report.md"), report);
    return { verdict, report };
  } finally {
    await client.close();
  }
}

async function main() {
  const [request, named] = process.argv.slice(2);
  if (!request)
    throw new Error(
      "Usage: npm run economy:proof -- <spec.json> | --refresh-live | --keep-past <database>"
    );
  if (request === "--keep-past") {
    const client = await connectLocal();
    try {
      console.log(`Kept a copy of turn ${await keepPast(client, named)}`);
    } finally {
      await client.close();
    }
    return;
  }
  const refresh = request === "--refresh-live";
  const id =
    named ??
    (refresh
      ? "refresh-live"
      : `${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`);
  const directory = folder("runs", id);
  const state = path.join(directory, "state.json");
  const say = (message: string) => {
    writeJson(state, { status: "running", message, pid: process.pid, at: new Date() });
    console.error(message);
  };
  try {
    if (refresh) {
      say("Copying the live economy");
      // Orders under way belong to the same moment as the world they are kept with.
      await pullDatasets(["builds"]);
      const client = await connectLocal();
      let stamp: WorldStamp;
      try {
        stamp = await captureLive(client);
        say(`Keeping a copy of turn ${stamp.turn}`);
        const world = client.db(worldDatabase("live", ""));
        await keepWorld(world, { stamp, orders: await readBuilds() });
      } finally {
        await client.close();
      }
      writeJson(state, { status: "done", message: `Live copied at turn ${stamp.turn}` });
      console.log(JSON.stringify(stamp));
      return;
    }
    const spec = JSON.parse(readFileSync(request, "utf8"));
    writeJson(path.join(directory, "spec.json"), spec);
    const { report, verdict } = await runProof(spec, directory, say);
    writeJson(state, { status: "done", finding: verdict.finding, at: new Date() });
    console.log(report);
    console.error(`Saved in ${path.relative(process.cwd(), directory) || HOME}`);
    process.exitCode = verdict.finding === "proven" ? 0 : verdict.finding === "refuted" ? 2 : 3;
  } catch (error) {
    writeJson(state, { status: "failed", message: String(error), at: new Date() });
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename)
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
