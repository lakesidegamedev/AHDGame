/**
 * Lightweight single-phase/substep turn-time reduction proof runner.
 *
 * Proves exact parity, Mongo command/byte/write deltas, CPU/wall deltas, and
 * critical-path turn-time projections in seconds without running a full turn.
 *
 * Usage:
 *   npx tsx scripts/perf/turn-proof.ts --list
 *   npx tsx scripts/perf/turn-proof.ts --slice <name> --baseline <dir> --candidate <dir> \
 *     [--pairs 5] [--warmup 1] [--latency-ms 1] [--turn-logs <json>] \
 *     [--source-uri <local-uri>] [--mongo-uri <local-uri>] [--docker-mongo] [--out <receipt.json>]
 *   npx tsx scripts/perf/turn-proof.ts --project-only --turn-logs <json> \
 *     --receipts <r1.json,r2.json> [--overlap <phase:target,...>] [--out <summary.json>]
 *
 * Zero regular expressions are used anywhere in this file.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";
import {
  formatProofSummaryMarkdown,
  projectTurnTimeReduction,
  type PhaseReductionInput,
  type ProofReceiptLike,
  type ProofSideMetrics,
  type TurnTimeProjectionSummary,
} from "./turnCriticalPath";
import type { TurnLogLike } from "@/lib/observability/turnAttribution";
import {
  diffCanonicalValues,
  getSlice,
  listSlices,
  type SliceDefinition,
} from "./turn-proof-slices";
import {
  assertSafeWriteTarget,
  isLoopbackMongoUri,
  parseMongoUri,
  type WorkerResult,
} from "./turn-proof-worker";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = resolve(SCRIPT_DIR, "turn-proof-worker.ts");
const SLICES_SCRIPT = resolve(SCRIPT_DIR, "turn-proof-slices.ts");

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx === -1 ? undefined : process.argv[idx + 1];
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function parseIntArg(flag: string, fallback: number): number {
  const raw = argValue(flag);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid integer for ${flag}: ${raw}`);
  }
  return value;
}

function parseFloatArg(flag: string, fallback: number): number {
  const raw = argValue(flag);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid number for ${flag}: ${raw}`);
  }
  return value;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveFn) => setTimeout(resolveFn, ms));
}

async function getFreeLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveFn, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolveFn();
    });
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  await new Promise<void>((resolveFn) => server.close(() => resolveFn()));
  if (!port) throw new Error("Failed to allocate a free loopback port.");
  return port;
}

function hasLocalMongod(): boolean {
  const res = spawnSync("mongod", ["--version"], { stdio: "ignore" });
  return res.status === 0;
}

interface MongoBackend {
  kind: "external" | "isolated-mongod" | "docker-mongo";
  baseUri: string;
  createTempDbName(sliceName: string): string;
  dropDb(dbName: string): Promise<void>;
  close(): Promise<void>;
}

function makeDbName(sliceName: string): string {
  const sanitized = sliceName.split("-").join("_").slice(0, 24);
  const shortId = randomUUID().split("-").join("").slice(0, 12);
  return `ahd_turn_proof_${sanitized}_${shortId}`;
}

async function waitForPrimary(uri: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let client: MongoClient | null = null;
    try {
      client = new MongoClient(uri, { serverSelectionTimeoutMS: 2_000 });
      await client.connect();
      const hello = await client.db("admin").command({ hello: 1 });
      if (hello?.isWritablePrimary) return;
    } catch {
      // Wait for replica set primary election.
    } finally {
      if (client) await client.close().catch(() => {});
    }
    await sleep(250);
  }
  throw new Error("Timed out waiting for MongoDB primary.");
}

async function startMongoBackend(options: {
  mongoUri?: string;
  forceDocker: boolean;
}): Promise<MongoBackend> {
  if (options.mongoUri) {
    if (!isLoopbackMongoUri(options.mongoUri)) {
      throw new Error("Refusing non-loopback --mongo-uri.");
    }
    const parsed = parseMongoUri(options.mongoUri);
    const hostList = parsed!.hosts.join(",");
    const baseUri = `mongodb://${hostList}`;
    return {
      kind: "external",
      baseUri,
      createTempDbName: makeDbName,
      async dropDb(dbName: string) {
        assertSafeWriteTarget(`${baseUri}/${dbName}`, dbName);
        const client = new MongoClient(`${baseUri}/${dbName}?directConnection=true`, {
          serverSelectionTimeoutMS: 10_000,
        });
        try {
          await client.connect();
          await client.db(dbName).dropDatabase();
        } finally {
          await client.close().catch(() => {});
        }
      },
      async close() {},
    };
  }

  if (!options.forceDocker && hasLocalMongod()) {
    const fixtureMod = await import("@/lib/test-utils/realMongoFixture");
    const isolated = await fixtureMod.startIsolatedMongod("ahd-turn-proof-", {
      replicaSet: "proofRs",
    });
    const host = new URL(isolated.uri).host;
    const baseUri = `mongodb://${host}`;
    await isolated.client.db("admin").command({
      replSetInitiate: {
        _id: "proofRs",
        members: [{ _id: 0, host }],
      },
    });
    await waitForPrimary(`${baseUri}/admin?directConnection=true`);
    return {
      kind: "isolated-mongod",
      baseUri,
      createTempDbName: makeDbName,
      async dropDb(dbName: string) {
        assertSafeWriteTarget(`${baseUri}/${dbName}`, dbName);
        await isolated.client.db(dbName).dropDatabase();
      },
      async close() {
        await fixtureMod.stopIsolatedMongod(isolated);
      },
    };
  }

  // Ephemeral Docker mongo:7 fallback bound strictly to loopback.
  const port = await getFreeLoopbackPort();
  const shortId = randomUUID().split("-").join("").slice(0, 12);
  const containerName = `ahd-turn-proof-${shortId}`;
  const baseUri = `mongodb://127.0.0.1:${port}`;
  try {
    execFileSync(
      "docker",
      [
        "run",
        "--rm",
        "-d",
        "--ulimit",
        "nofile=65536:65536",
        "-p",
        `127.0.0.1:${port}:27017`,
        "--name",
        containerName,
        "mongo:7",
        "--replSet",
        "proofRs",
        "--wiredTigerCacheSizeGB",
        "0.5",
      ],
      { stdio: "pipe" }
    );

    const deadline = Date.now() + 30_000;
    let initiated = false;
    while (Date.now() < deadline) {
      let client: MongoClient | null = null;
      try {
        client = new MongoClient(`${baseUri}/admin?directConnection=true`, {
          serverSelectionTimeoutMS: 2_000,
        });
        await client.connect();
        await client.db("admin").command({
          replSetInitiate: {
            _id: "proofRs",
            members: [{ _id: 0, host: "127.0.0.1:27017" }],
          },
        });
        initiated = true;
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("already initialized")) {
          initiated = true;
          break;
        }
      } finally {
        if (client) await client.close().catch(() => {});
      }
      await sleep(300);
    }
    if (!initiated) {
      throw new Error("Failed to initiate proofRs replica set in Docker mongo:7.");
    }
    await waitForPrimary(`${baseUri}/admin?directConnection=true`);
  } catch (err) {
    spawnSync("docker", ["rm", "-f", containerName], { stdio: "ignore" });
    throw err;
  }

  return {
    kind: "docker-mongo",
    baseUri,
    createTempDbName: makeDbName,
    async dropDb(dbName: string) {
      assertSafeWriteTarget(`${baseUri}/${dbName}`, dbName);
      const client = new MongoClient(`${baseUri}/${dbName}?directConnection=true`);
      try {
        await client.connect();
        await client.db(dbName).dropDatabase();
      } finally {
        await client.close().catch(() => {});
      }
    },
    async close() {
      spawnSync("docker", ["rm", "-f", containerName], { stdio: "ignore" });
    },
  };
}

function loadTurnLogs(path: string): TurnLogLike[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (Array.isArray(raw)) return raw as TurnLogLike[];
  if (raw && typeof raw === "object" && Array.isArray((raw as { logs?: unknown[] }).logs)) {
    return (raw as { logs: TurnLogLike[] }).logs;
  }
  throw new Error(`Turn logs JSON at ${path} must be an array or { logs: [...] }.`);
}

function parseOverlapFlags(raw: string | undefined): PhaseReductionInput[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((entry) => {
      const sep = entry.indexOf(":");
      if (sep === -1) {
        throw new Error(`Invalid --overlap entry "${entry}", expected phase:overlapWith.`);
      }
      return {
        phase: entry.slice(0, sep).trim(),
        overlapWith: entry.slice(sep + 1).trim(),
      };
    });
}

function reductionFromReceipt(receipt: ProofReceiptLike): PhaseReductionInput {
  const baseWall = receipt.baseline.medianLatencyAdjustedWallMs || receipt.baseline.medianWallMs;
  const candWall = receipt.candidate.medianLatencyAdjustedWallMs || receipt.candidate.medianWallMs;
  const scaleFactor =
    receipt.scaleFactor !== undefined
      ? receipt.scaleFactor
      : baseWall > 0
        ? Math.max(0, Math.min(1, candWall / baseWall))
        : 1;
  return {
    phase: receipt.targetPhase,
    ...(receipt.targetSubstep ? { substep: receipt.targetSubstep } : {}),
    scaleFactor,
    label: receipt.slice,
  };
}

function printSliceList(): void {
  const rows = listSlices().map((slice) => ({
    name: slice.name,
    mode: slice.mode,
    target: slice.targetSubstep ? `${slice.targetPhase}.${slice.targetSubstep}` : slice.targetPhase,
    reads: slice.readCollections.length,
    writes: slice.writeCollections.length,
  }));
  console.log("Available turn-proof slices:\n");
  for (const row of rows) {
    console.log(
      `  ${row.name.padEnd(26)} ${row.mode.padEnd(8)} ${row.target.padEnd(48)} reads=${row.reads} writes=${row.writes}`
    );
  }
}

function invokeWorker(input: {
  worktreeDir: string;
  slice: SliceDefinition;
  mode: "profile" | "warmup" | "timed";
  mongoUri?: string;
  dbName?: string;
  sourceUri?: string;
  capturePath?: string;
  outJson: string;
}): WorkerResult {
  const absWorktree = resolve(input.worktreeDir);
  const tsxCli = resolve(absWorktree, "node_modules/tsx/dist/cli.mjs");
  const tsconfigPath = resolve(absWorktree, "tsconfig.json");
  if (!existsSync(tsxCli)) {
    throw new Error(`Missing tsx CLI in worktree: ${tsxCli}`);
  }
  const args = [
    tsxCli,
    "--tsconfig",
    tsconfigPath,
    WORKER_SCRIPT,
    "--slice",
    input.slice.name,
    "--slices-module",
    SLICES_SCRIPT,
    "--mode",
    input.mode,
    "--out-json",
    input.outJson,
  ];
  if (input.mongoUri && input.dbName) {
    args.push("--mongo-uri", input.mongoUri, "--db-name", input.dbName);
  }
  if (input.sourceUri) {
    args.push("--source-uri", input.sourceUri);
  }
  if (input.capturePath) {
    args.push("--capture-path", input.capturePath);
  }
  const res = spawnSync(process.execPath, args, {
    cwd: absWorktree,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    timeout: 180_000,
  });
  if (res.status !== 0) {
    throw new Error(
      `Worker failed (mode=${input.mode}, cwd=${absWorktree}, status=${res.status}):\n${res.stderr || res.stdout}`
    );
  }
  return JSON.parse(readFileSync(input.outJson, "utf8")) as WorkerResult;
}

function summarizeSide(
  profile: WorkerResult,
  timedRuns: WorkerResult[],
  latencyMs: number
): ProofSideMetrics {
  const medianWallMs = median(timedRuns.map((r) => r.wallMs));
  const medianThreadCpuMs = median(timedRuns.map((r) => r.threadCpuMs));
  const rssPeakBytes = Math.max(0, ...timedRuns.map((r) => r.rssPeakBytes));
  return {
    roundTrips: profile.roundTrips,
    documents: profile.documents,
    bytes: profile.bytes,
    writeCommands: profile.writeCommands,
    documentsWritten: profile.documentsWritten,
    writeBytes: profile.writeBytes,
    medianWallMs,
    medianThreadCpuMs,
    medianLatencyAdjustedWallMs: medianWallMs + profile.roundTrips * latencyMs,
    rssPeakBytes,
  };
}

interface FullProofReceipt extends ProofReceiptLike {
  createdAt: string;
  mongoBackend: string;
  baselineDir: string;
  candidateDir: string;
  baselineDigest: string;
  candidateDigest: string;
  parityDiffs: string[];
  baselineSubsteps?: WorkerResult["substeps"];
  candidateSubsteps?: WorkerResult["substeps"];
  baselineTopCollections: WorkerResult["topCollections"];
  candidateTopCollections: WorkerResult["topCollections"];
  baselineRuns: Array<{
    wallMs: number;
    threadCpuMs: number;
    rssPeakBytes: number;
    digest: string;
  }>;
  candidateRuns: Array<{
    wallMs: number;
    threadCpuMs: number;
    rssPeakBytes: number;
    digest: string;
  }>;
}

async function runProjectOnly(): Promise<void> {
  const turnLogsPath = argValue("--turn-logs");
  const receiptsArg = argValue("--receipts");
  const outPath = argValue("--out");
  if (!turnLogsPath || !receiptsArg) {
    throw new Error("--project-only requires --turn-logs and --receipts.");
  }
  const logs = loadTurnLogs(resolve(turnLogsPath));
  const receiptPaths = receiptsArg
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const reductions: PhaseReductionInput[] = [];
  for (const rPath of receiptPaths) {
    const receipt = JSON.parse(readFileSync(resolve(rPath), "utf8")) as ProofReceiptLike;
    reductions.push(reductionFromReceipt(receipt));
  }
  reductions.push(...parseOverlapFlags(argValue("--overlap")));
  const summary: TurnTimeProjectionSummary = projectTurnTimeReduction(logs, reductions);
  if (outPath) {
    writeFileSync(resolve(outPath), JSON.stringify(summary, null, 2));
    console.log(`Wrote projection summary to ${outPath}`);
  }
  const lines = [
    "### Combined Turn-Time Projection",
    "",
    "| Tier | Turns | Baseline Med ms | Projected Med ms | Solo Saved Med ms | Barrier Saved Med ms | Mean Reduction |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    `| all | ${summary.overall.turns} | ${summary.overall.medianBaselineWallMs.toFixed(0)} | ${summary.overall.medianProjectedWallMs.toFixed(0)} | ${summary.overall.medianSoloSavedMs.toFixed(0)} | ${summary.overall.medianBarrierSavedMs.toFixed(0)} | ${summary.overall.meanPctReduction.toFixed(1)}% |`,
  ];
  for (const tier of ["quiet", "nppAction", "fundRebalance"] as const) {
    const t = summary.byTier[tier];
    if (t.turns === 0) continue;
    lines.push(
      `| ${tier} | ${t.turns} | ${t.medianBaselineWallMs.toFixed(0)} | ${t.medianProjectedWallMs.toFixed(0)} | ${t.medianSoloSavedMs.toFixed(0)} | ${t.medianBarrierSavedMs.toFixed(0)} | ${t.meanPctReduction.toFixed(1)}% |`
    );
  }
  console.log(lines.join("\n"));
}

async function runSliceComparison(): Promise<void> {
  const sliceName = argValue("--slice");
  const baselineDir = argValue("--baseline");
  const candidateDir = argValue("--candidate");
  const pairs = parseIntArg("--pairs", 5);
  const warmup = parseIntArg("--warmup", 1);
  const latencyMs = parseFloatArg("--latency-ms", 1);
  const turnLogsPath = argValue("--turn-logs");
  const sourceUri = argValue("--source-uri");
  const mongoUri = argValue("--mongo-uri");
  const forceDocker = hasFlag("--docker-mongo");
  const outPath = argValue("--out");

  if (!sliceName || !baselineDir || !candidateDir) {
    throw new Error("Required flags: --slice <name> --baseline <dir> --candidate <dir>");
  }
  if (pairs < 1) {
    throw new Error("--pairs must be at least 1.");
  }
  const slice = getSlice(sliceName);
  if (!slice) {
    throw new Error(`Unknown slice "${sliceName}". Run with --list to see valid slices.`);
  }
  if (sourceUri && !isLoopbackMongoUri(sourceUri)) {
    throw new Error("Refusing non-loopback --source-uri.");
  }

  const workDir = mkdtempSync(join(tmpdir(), "ahd-turn-proof-"));
  let backend: MongoBackend | null = null;
  let runSeq = 0;

  const executeOnce = async (
    side: "baseline" | "candidate",
    mode: "profile" | "warmup" | "timed",
    capturePath?: string
  ): Promise<WorkerResult> => {
    runSeq += 1;
    const outJson = join(workDir, `${runSeq}-${side}-${mode}.json`);
    const dir = side === "baseline" ? baselineDir : candidateDir;
    const dbName = backend ? backend.createTempDbName(slice.name) : undefined;
    const runUri =
      backend && dbName ? `${backend.baseUri}/${dbName}?directConnection=true` : undefined;
    try {
      return invokeWorker({
        worktreeDir: dir,
        slice,
        mode,
        mongoUri: runUri,
        dbName,
        sourceUri,
        capturePath,
        outJson,
      });
    } finally {
      if (backend && dbName) {
        await backend.dropDb(dbName).catch(() => {});
      }
    }
  };

  try {
    if (slice.mode === "mongo") {
      backend = await startMongoBackend({ mongoUri, forceDocker });
    }

    const baselineProfile = await executeOnce("baseline", "profile");
    const candidateProfile = await executeOnce("candidate", "profile");

    for (let i = 0; i < warmup; i++) {
      await executeOnce("baseline", "warmup");
      await executeOnce("candidate", "warmup");
    }

    const baselineTimed: WorkerResult[] = [];
    const candidateTimed: WorkerResult[] = [];
    for (let p = 0; p < pairs; p++) {
      if (p % 2 === 0) {
        baselineTimed.push(await executeOnce("baseline", "timed"));
        candidateTimed.push(await executeOnce("candidate", "timed"));
      } else {
        candidateTimed.push(await executeOnce("candidate", "timed"));
        baselineTimed.push(await executeOnce("baseline", "timed"));
      }
    }

    const allBaselineDigests = new Set([
      baselineProfile.digest,
      ...baselineTimed.map((r) => r.digest),
    ]);
    const allCandidateDigests = new Set([
      candidateProfile.digest,
      ...candidateTimed.map((r) => r.digest),
    ]);
    const parityOk =
      allBaselineDigests.size === 1 &&
      allCandidateDigests.size === 1 &&
      baselineProfile.digest === candidateProfile.digest;

    let parityDiffs: string[] = [];
    if (!parityOk) {
      const baseCap = join(workDir, "parity-baseline.json");
      const candCap = join(workDir, "parity-candidate.json");
      await executeOnce("baseline", "profile", baseCap);
      await executeOnce("candidate", "profile", candCap);
      const left = JSON.parse(readFileSync(baseCap, "utf8")) as unknown;
      const right = JSON.parse(readFileSync(candCap, "utf8")) as unknown;
      parityDiffs = diffCanonicalValues(left, right, 20);
      if (parityDiffs.length === 0) {
        parityDiffs = [
          `digest mismatch: baseline=${baselineProfile.digest} candidate=${candidateProfile.digest}`,
        ];
      }
    }

    const baselineMetrics = summarizeSide(baselineProfile, baselineTimed, latencyMs);
    const candidateMetrics = summarizeSide(candidateProfile, candidateTimed, latencyMs);
    const baseAdj = baselineMetrics.medianLatencyAdjustedWallMs || baselineMetrics.medianWallMs;
    const candAdj = candidateMetrics.medianLatencyAdjustedWallMs || candidateMetrics.medianWallMs;
    const scaleFactor = baseAdj > 0 ? Math.max(0, Math.min(1, candAdj / baseAdj)) : 1;

    const receipt: FullProofReceipt = {
      slice: slice.name,
      targetPhase: slice.targetPhase,
      ...(slice.targetSubstep ? { targetSubstep: slice.targetSubstep } : {}),
      mode: slice.mode,
      parityOk,
      latencyMs,
      pairs,
      scaleFactor,
      baseline: baselineMetrics,
      candidate: candidateMetrics,
      ...(baselineProfile.explain ? { baselineExplain: baselineProfile.explain } : {}),
      ...(candidateProfile.explain ? { candidateExplain: candidateProfile.explain } : {}),
      createdAt: new Date().toISOString(),
      mongoBackend: backend?.kind ?? "offline",
      baselineDir: resolve(baselineDir),
      candidateDir: resolve(candidateDir),
      baselineDigest: baselineProfile.digest,
      candidateDigest: candidateProfile.digest,
      parityDiffs,
      ...(baselineProfile.substeps ? { baselineSubsteps: baselineProfile.substeps } : {}),
      ...(candidateProfile.substeps ? { candidateSubsteps: candidateProfile.substeps } : {}),
      baselineTopCollections: baselineProfile.topCollections,
      candidateTopCollections: candidateProfile.topCollections,
      baselineRuns: baselineTimed.map((r) => ({
        wallMs: r.wallMs,
        threadCpuMs: r.threadCpuMs,
        rssPeakBytes: r.rssPeakBytes,
        digest: r.digest,
      })),
      candidateRuns: candidateTimed.map((r) => ({
        wallMs: r.wallMs,
        threadCpuMs: r.threadCpuMs,
        rssPeakBytes: r.rssPeakBytes,
        digest: r.digest,
      })),
    };

    if (turnLogsPath) {
      const logs = loadTurnLogs(resolve(turnLogsPath));
      receipt.projection = projectTurnTimeReduction(logs, [
        reductionFromReceipt(receipt),
        ...parseOverlapFlags(argValue("--overlap")),
      ]);
    }

    if (outPath) {
      writeFileSync(resolve(outPath), JSON.stringify(receipt, null, 2));
    }

    console.log(formatProofSummaryMarkdown(receipt));
    if (!parityOk) {
      console.error("\nPARITY MISMATCH (first 20 diffs):");
      for (const line of parityDiffs) {
        console.error(`  - ${line}`);
      }
      process.exitCode = 1;
    }
  } finally {
    if (backend) {
      await backend.close().catch(() => {});
    }
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  if (hasFlag("--list")) {
    printSliceList();
    return;
  }
  if (hasFlag("--project-only")) {
    await runProjectOnly();
    return;
  }
  await runSliceComparison();
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
