/**
 * One proof job in one process. It runs the engine of the checkout it is started
 * in, so the same file drives the current code and the proposed code.
 *
 *   PROOF_MONGO_URI=... tsx scripts/economy-proof/worker.ts '<job json>'
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MongoClient, type Db } from "mongodb";
import { isLocalMongoUri, isProofDatabase } from "./rules/captureRules";
import { readTurnReading } from "./readings";
import type { TurnReading } from "./rules/types";

export type ProofJob =
  | { kind: "seed"; database: string; preset: string; regionMode: "full" | "rp"; out: string }
  | {
      kind: "turns";
      database: string;
      turns: number;
      out: string;
      /** Same salt in every arm, so all arms draw the same random numbers. */
      salt: string;
      /** gameConfig changes under test, applied before the first turn. */
      config?: Record<string, unknown>;
      /** Relative wallet nudge for a placebo arm. 0 or absent leaves the world alone. */
      nudge?: { size: number; key: string };
    };

export interface ArmOutput {
  readings: TurnReading[];
  failedPhases: string[];
  seconds: number;
}

function hash(text: string): number {
  let state = 2_166_136_261;
  for (let i = 0; i < text.length; i++)
    state = Math.imul(state ^ text.charCodeAt(i), 16_777_619) >>> 0;
  return state;
}

function seededRandom(text: string): () => number {
  let state = hash(text);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const fromSource = <T>(file: string): Promise<T> =>
  import(pathToFileURL(path.join(process.cwd(), "src", file)).href) as Promise<T>;

async function seedWorld(db: Db, preset: string, regionMode: "full" | "rp") {
  const { resetAndBootstrapGameWorld } = await fromSource<
    typeof import("@/lib/admin/resetAndBootstrapGameWorld")
  >("lib/admin/resetAndBootstrapGameWorld.ts");
  const result = await resetAndBootstrapGameWorld({
    db,
    mode: "historical",
    preset,
    regionMode,
    resetReference: true,
    deleteProfiles: false,
    adminUsername: "ECONOMY PROOF",
    log: () => {},
  });
  // Audit findings leave a complete world. Anything else means part of it was never built.
  const failures = result.failures ?? [];
  const unfinished = failures.filter((failure) => failure.phase !== "audit");
  for (const failure of failures) console.error("Reset finding", JSON.stringify(failure));
  if (result.status === "failed" || unfinished.length > 0)
    throw new Error(`The ${preset} reset ended ${result.status}. See its findings above`);
}

/**
 * Moves every household wallet and company till by a hair. A fresh world has no
 * wallets until its opening settles, and the opening fingerprints company cash,
 * so there the nudge waits for the first turn that starts with wallets.
 */
async function nudgeCash(db: Db, nudge: { size: number; key: string }): Promise<boolean> {
  const moveAll = async (name: string, field: string) => {
    const holders = db.collection(name);
    const rows = await holders.find({ [field]: { $gt: 0 } }, { projection: { _id: 1 } }).toArray();
    if (rows.length === 0) return false;
    const factor = (id: unknown) =>
      1 + (hash(nudge.key + String(id)) % 2 === 0 ? nudge.size : -nudge.size);
    await holders.bulkWrite(
      rows.map(({ _id }) => ({
        updateOne: { filter: { _id }, update: { $mul: { [field]: factor(_id) } } },
      })),
      { ordered: false }
    );
    return true;
  };
  return (
    (await moveAll("producerEconomyAccounts", "cash")) &&
    (await moveAll("corporations", "liquidCapital"))
  );
}

async function runTurns(db: Db, job: Extract<ProofJob, { kind: "turns" }>): Promise<ArmOutput> {
  const started = Date.now();
  await db.collection("gameConfig").updateOne(
    { _id: "default" as never },
    {
      $set: {
        ...job.config,
        simSandbox: true,
        simTurnPhaseMode: "economy-only",
        economyPauseUntilTurn: null,
      },
    },
    { upsert: true }
  );
  await db
    .collection("gameState")
    .updateOne({ _id: "current" as never }, { $set: { isActive: true } });
  let waiting = job.nudge && job.nudge.size > 0 ? job.nudge : undefined;
  const { processTurn } = await fromSource<typeof import("@/lib/turnSystem")>("lib/turnSystem.ts");
  const readings: TurnReading[] = [];
  const failedPhases = new Set<string>();
  for (let i = 0; i < job.turns; i++) {
    if (waiting && (await nudgeCash(db, waiting))) waiting = undefined;
    const result = await processTurn({ force: true } as Parameters<typeof processTurn>[0]);
    if (!result.success && result.turn == null) throw new Error("A turn did not run");
    const log = await db
      .collection("turnLogs")
      .findOne({ turn: result.turn }, { sort: { _id: -1 }, projection: { failedPhases: 1 } });
    for (const phase of (log?.failedPhases as string[] | undefined) ?? []) failedPhases.add(phase);
    readings.push(await readTurnReading(db, result.turn));
  }
  if (waiting) throw new Error("No wallets ever appeared, so this run was never nudged");
  return {
    readings,
    failedPhases: [...failedPhases],
    seconds: Math.round((Date.now() - started) / 1000),
  };
}

async function main() {
  const job = JSON.parse(process.argv[2] ?? "") as ProofJob;
  const uri = process.env.PROOF_MONGO_URI ?? "";
  if (!isLocalMongoUri(uri) || !isProofDatabase(job.database))
    throw new Error("Proof jobs only run on a proof world on this machine");
  const url = new URL(uri);
  url.pathname = `/${job.database}`;
  Object.assign(process.env, {
    NODE_ENV: "test",
    MONGODB_URI: url.toString(),
    MONGODB_DB: job.database,
    MONGO_DB_NAME: job.database,
    AHD_TURN_ROUNDTRIP_MONITOR: "0",
    ...(job.kind === "turns" ? { SIM_RNG_SALT: job.salt } : {}),
  });
  Math.random = seededRandom(job.kind === "turns" ? job.salt : `seed:${job.preset}`);
  const client = await MongoClient.connect(url.toString());
  try {
    const db = client.db(job.database);
    if (job.kind === "seed") {
      await seedWorld(db, job.preset, job.regionMode);
      writeFileSync(job.out, JSON.stringify({ preset: job.preset }));
    } else {
      writeFileSync(job.out, JSON.stringify(await runTurns(db, job)));
    }
  } finally {
    await client.close();
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  }
);
