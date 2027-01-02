/**
 * Single-invocation worker executed inside either the baseline or candidate
 * worktree by `scripts/perf/turn-proof.ts`.
 *
 * Loads target implementation modules from `process.cwd()` so both sides run
 * their own code against the exact same fixture and capture logic.
 * Zero regular expressions are used anywhere in this file.
 */

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MongoClient, type Db, type Document } from "mongodb";
import type { ProofExplainSummary } from "./turnCriticalPath";
import type { SliceDefinition } from "./turn-proof-slices";

export interface ParsedMongoUri {
  hosts: string[];
  dbName: string;
}

/** Parse mongodb:// host list and database name using plain string operations. */
export function parseMongoUri(uri: string): ParsedMongoUri | null {
  if (!uri || !uri.startsWith("mongodb://")) return null;
  const withoutScheme = uri.slice("mongodb://".length);
  const queryIdx = withoutScheme.indexOf("?");
  const beforeQuery = queryIdx === -1 ? withoutScheme : withoutScheme.slice(0, queryIdx);
  const slashIdx = beforeQuery.indexOf("/");
  const authority = slashIdx === -1 ? beforeQuery : beforeQuery.slice(0, slashIdx);
  const dbName = slashIdx === -1 ? "" : beforeQuery.slice(slashIdx + 1);
  const atIdx = authority.lastIndexOf("@");
  const hostList = atIdx === -1 ? authority : authority.slice(atIdx + 1);
  if (!hostList) return null;
  const hosts = hostList.split(",").filter(Boolean);
  if (hosts.length === 0) return null;
  return { hosts, dbName };
}

function stripHostPort(hostPort: string): string {
  if (hostPort.startsWith("[")) {
    const closeIdx = hostPort.indexOf("]");
    return closeIdx === -1 ? hostPort : hostPort.slice(1, closeIdx);
  }
  const colonIdx = hostPort.indexOf(":");
  return colonIdx === -1 ? hostPort : hostPort.slice(0, colonIdx);
}

/** Return true only when every host in a mongodb:// URI is loopback. */
export function isLoopbackMongoUri(uri: string): boolean {
  const parsed = parseMongoUri(uri);
  if (!parsed) return false;
  return parsed.hosts.every((hostPort) => {
    const host = stripHostPort(hostPort).toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  });
}

/** Refuse non-loopback URIs and any database outside the dedicated scratch prefix. */
export function assertSafeWriteTarget(uri: string, dbName: string): void {
  if (!isLoopbackMongoUri(uri)) {
    throw new Error("Refusing non-loopback MongoDB URI for turn proof write target.");
  }
  const lower = dbName.toLowerCase();
  if (!lower.startsWith("ahd_turn_proof_")) {
    throw new Error(
      `Refusing write target database outside ahd_turn_proof_ prefix: ${dbName || "(empty)"}`
    );
  }
}

export interface WorkerResult {
  mode: "profile" | "warmup" | "timed";
  slice: string;
  wallMs: number;
  threadCpuMs: number;
  rssPeakBytes: number;
  digest: string;
  docCounts: Record<string, number>;
  canonicalJsonPath?: string;
  roundTrips: number;
  documents: number;
  bytes: number;
  writeCommands: number;
  documentsWritten: number;
  writeBytes: number;
  topCollections: Array<{
    collection: string;
    roundTrips: number;
    documents: number;
    bytes: number;
    writeCommands: number;
    documentsWritten: number;
    writeBytes: number;
  }>;
  substeps?: Record<
    string,
    { ms: number; calls?: number; threadCpuMs?: number; roundTrips?: number }
  >;
  explain?: ProofExplainSummary[];
}

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx === -1 ? undefined : process.argv[idx + 1];
}

function threadCpuNowMs(): number {
  if (typeof process.threadCpuUsage !== "function") return 0;
  try {
    const usage = process.threadCpuUsage();
    return (usage.user + usage.system) / 1000;
  } catch {
    return 0;
  }
}

async function copyCollectionsReadOnly(
  sourceUri: string,
  targetDb: Db,
  collections: readonly string[]
): Promise<void> {
  if (!isLoopbackMongoUri(sourceUri)) {
    throw new Error("Refusing non-loopback --source-uri for turn proof copy.");
  }
  const parsed = parseMongoUri(sourceUri);
  const sourceClient = new MongoClient(sourceUri, { readPreference: "primaryPreferred" });
  try {
    await sourceClient.connect();
    const sourceDb = parsed?.dbName ? sourceClient.db(parsed.dbName) : sourceClient.db();
    for (const name of [...new Set(collections)]) {
      const targetCol = targetDb.collection(name);
      await targetCol.deleteMany({});
      const cursor = sourceDb.collection(name).find({}, { batchSize: 1_000 });
      let batch: Document[] = [];
      for await (const doc of cursor) {
        batch.push(doc as Document);
        if (batch.length >= 1_000) {
          await targetCol.insertMany(batch, { ordered: false });
          batch = [];
        }
      }
      if (batch.length > 0) {
        await targetCol.insertMany(batch, { ordered: false });
      }
    }
  } finally {
    await sourceClient.close();
  }
}

async function runWorker(): Promise<void> {
  const sliceName = argValue("--slice");
  const slicesModulePath = argValue("--slices-module");
  const runMode = (argValue("--mode") ?? "timed") as "profile" | "warmup" | "timed";
  const mongoUri = argValue("--mongo-uri");
  const sourceUri = argValue("--source-uri");
  const dbName = argValue("--db-name");
  const capturePath = argValue("--capture-path");
  const outJson = argValue("--out-json");

  if (!sliceName || !slicesModulePath || !outJson) {
    throw new Error("Worker requires --slice, --slices-module, and --out-json.");
  }

  // Configure profiler flag before importing workerConfig/mongoRoundTrips.
  (process.env as Record<string, string | undefined>).NODE_ENV = "test";
  process.env.OBSERVABILITY_DB_MONITOR = "false";
  process.env.AHD_TURN_ROUNDTRIP_PROFILE = runMode === "profile" ? "1" : "0";

  const slicesMod = (await import(pathToFileURL(slicesModulePath).href)) as {
    getSlice: (name: string) => SliceDefinition | undefined;
    createSeededRng: () => () => number;
    importTargetModule: <T = Record<string, unknown>>(cwd: string, relPath: string) => Promise<T>;
    extractExplainSummary: (name: string, explainDoc: Document) => ProofExplainSummary;
  };
  const slice = slicesMod.getSlice(sliceName);
  if (!slice) {
    throw new Error(`Unknown slice: ${sliceName}`);
  }

  const cwd = process.cwd();
  const realDateNow = Date.now;
  let client: MongoClient | null = null;
  let db: Db | null = null;

  try {
    if (slice.mode === "mongo") {
      if (!mongoUri || !dbName) {
        throw new Error(`Mongo slice "${sliceName}" requires --mongo-uri and --db-name.`);
      }
      assertSafeWriteTarget(mongoUri, dbName);
      process.env.MONGODB_URI = mongoUri;
      client = new MongoClient(mongoUri, {
        monitorCommands: runMode === "profile",
        serverSelectionTimeoutMS: 10_000,
      });
      await client.connect();
      db = client.db(dbName);
    }

    const copiedFromSource = Boolean(sourceUri && db);
    if (copiedFromSource && sourceUri && db) {
      await copyCollectionsReadOnly(sourceUri, db, [
        ...slice.readCollections,
        ...slice.writeCollections,
      ]);
    }

    const fixture = await slice.seedFixture(db, { copiedFromSource });
    if (db && slice.ensureIndexes) {
      await slice.ensureIndexes(db, cwd);
    }

    const explain: ProofExplainSummary[] = [];
    const capturedCommands: Array<{ name: string; command: Document }> = [];
    const seenShapes = new Set<string>();
    const readColSet = new Set<string>(slice.readCollections);
    let capturingCommands = false;

    const stripExplainKeys = (cmd: Document): Document => {
      const clean: Document = {};
      for (const [key, value] of Object.entries(cmd)) {
        if (
          key === "$db" ||
          key === "lsid" ||
          key === "$clusterTime" ||
          key === "$readPreference" ||
          key === "txnNumber" ||
          key === "autocommit" ||
          key === "batchSize" ||
          key === "cursor"
        ) {
          continue;
        }
        clean[key] = value;
      }
      return clean;
    };

    if (client && runMode === "profile") {
      client.on("commandStarted", (event) => {
        if (!capturingCommands || capturedCommands.length >= 8) return;
        if (event.commandName !== "find" && event.commandName !== "aggregate") return;
        const cmd = event.command as Document;
        const colName = String(cmd[event.commandName] ?? "");
        if (!colName || !readColSet.has(colName)) return;
        const shapeKey =
          event.commandName +
          ":" +
          colName +
          ":" +
          JSON.stringify(event.commandName === "find" ? (cmd.filter ?? {}) : (cmd.pipeline ?? []));
        if (seenShapes.has(shapeKey)) return;
        seenShapes.add(shapeKey);
        capturedCommands.push({
          name: `${event.commandName}:${colName}#${capturedCommands.length + 1}`,
          command: stripExplainKeys(cmd),
        });
      });
    }

    const rtMod = await slicesMod.importTargetModule<{
      resetRoundTripProfiler: () => void;
      beginPhaseProfiling: (phase: string) => void;
      endPhaseProfiling: (phase: string) => void;
      roundTripReport: (top?: number) => Array<{
        phase: string;
        roundTrips: number;
        documents: number;
        bytes: number;
        writeCommands: number;
        documentsWritten: number;
        writeBytes: number;
        topCollections: WorkerResult["topCollections"];
      }>;
    }>(cwd, "src/lib/observability/mongoRoundTrips.ts");

    const monitorMod =
      client && runMode === "profile"
        ? await slicesMod.importTargetModule<{
            attachMongoCommandMonitor?: (c: MongoClient) => void;
          }>(cwd, "src/lib/observability/mongoMonitor.ts")
        : null;
    if (client && runMode === "profile" && monitorMod?.attachMongoCommandMonitor) {
      monitorMod.attachMongoCommandMonitor(client);
    }

    const runtimeMod = await slicesMod.importTargetModule<{
      createTurnPhaseRuntime: (input: {
        db: Pick<Db, "collection">;
        phaseStatuses: Record<string, unknown>;
        warnings: string[];
        currentPhaseRef: { current: string | null };
        turn?: number;
        statusPersistence?: "processingLock" | "memory";
      }) => {
        runPhase: <T>(
          name: string,
          fn: () => Promise<T>,
          options?: { checkpoint?: boolean }
        ) => Promise<T>;
      };
    }>(cwd, "src/simulation/engine/turnPhaseRuntime.ts");

    const ledgerMod = await slicesMod.importTargetModule<{
      runWithLedgerTurn: <T>(turn: number, work: () => Promise<T>) => Promise<T>;
    }>(cwd, "src/lib/ledger/ledgerTurn.ts");

    const appMod = await slicesMod.importTargetModule<{
      runWithAppropriationsFlags: <T>(
        flags: {
          startTurn: number | null;
          enforceAnnualAppropriations: boolean;
          universalTaxesEnabled: boolean;
        },
        work: () => T
      ) => T;
    }>(cwd, "src/lib/appropriations/runtimeScope.ts");

    const substepMod = await slicesMod.importTargetModule<{
      takePhaseSubsteps?: (
        phase: string
      ) =>
        | Record<string, { ms: number; calls?: number; threadCpuMs?: number; roundTrips?: number }>
        | undefined;
    }>(cwd, "src/lib/observability/phaseSubsteps.ts");

    rtMod.resetRoundTripProfiler();

    const phaseStatuses: Record<string, unknown> = {};
    const warnings: string[] = [];
    const currentPhaseRef = { current: null as string | null };
    const fakeDbForOffline = {
      collection() {
        throw new Error("Offline slice attempted to access MongoDB.");
      },
    } as unknown as Pick<Db, "collection">;

    const runtime = runtimeMod.createTurnPhaseRuntime({
      db: db ?? fakeDbForOffline,
      phaseStatuses,
      warnings,
      currentPhaseRef,
      turn: fixture.turn,
      statusPersistence: "memory",
    });

    // Freeze Date.now() to the slice clock so timestamps and deadlines match.
    const frozenMs = fixture.now.getTime();
    Date.now = () => frozenMs;
    const rng = slicesMod.createSeededRng();
    // Use a proof-scoped phase name so `runPhase` tracks traceId, round trips,
    // and substeps without enforcing full-phase resume-result serialization.
    const runtimePhaseName = slice.targetSubstep
      ? `proof:${slice.targetPhase}:${slice.targetSubstep}`
      : `proof:${slice.targetPhase}`;

    if (runMode === "profile") {
      capturingCommands = true;
      rtMod.beginPhaseProfiling(runtimePhaseName);
    }

    const cpuStart = threadCpuNowMs();
    const wallStart = performance.now();
    let result: unknown;
    try {
      await appMod.runWithAppropriationsFlags(
        {
          startTurn: null,
          enforceAnnualAppropriations: false,
          universalTaxesEnabled: false,
        },
        () =>
          ledgerMod.runWithLedgerTurn(fixture.turn, () =>
            runtime.runPhase(runtimePhaseName, async () => {
              result = await slice.run({
                db,
                fixture,
                rng,
                cwd,
              });
            })
          )
      );
    } finally {
      capturingCommands = false;
      if (runMode === "profile") {
        rtMod.endPhaseProfiling(runtimePhaseName);
      }
      Date.now = realDateNow;
    }

    const wallMs = performance.now() - wallStart;
    const threadCpuMs = Math.max(0, threadCpuNowMs() - cpuStart);
    const rssPeakBytes = process.resourceUsage().maxRSS * 1024;

    if (runMode === "profile" && db) {
      for (const entry of capturedCommands) {
        try {
          const explained = (await db.command({
            explain: entry.command,
            verbosity: "executionStats",
          })) as Document;
          explain.push(slicesMod.extractExplainSummary(entry.name, explained));
        } catch {
          // Skip non-explainable command forms (e.g. transaction-scoped ops).
        }
      }
      if (explain.length === 0 && slice.explainQueries) {
        explain.push(...(await slice.explainQueries(db, fixture)));
      }
    }

    const reportRows = runMode === "profile" ? rtMod.roundTripReport(50) : [];
    const phaseRow = reportRows.find((row) => row.phase === runtimePhaseName) ?? reportRows[0];
    const phaseEntry = phaseStatuses[runtimePhaseName] as
      { status?: string; message?: string; substeps?: WorkerResult["substeps"] } | undefined;
    if (phaseEntry?.status === "failed") {
      throw new Error(
        `Proof slice "${slice.name}" failed inside runPhase: ${phaseEntry.message ?? "unknown error"}`
      );
    }
    const substeps = phaseEntry?.substeps ?? substepMod.takePhaseSubsteps?.(runtimePhaseName);

    const capture = await slice.captureState(db, result, {
      persistPath: capturePath,
    });

    const out: WorkerResult = {
      mode: runMode,
      slice: slice.name,
      wallMs,
      threadCpuMs,
      rssPeakBytes,
      digest: capture.digest,
      docCounts: capture.docCounts,
      ...(capture.canonicalJsonPath ? { canonicalJsonPath: capture.canonicalJsonPath } : {}),
      roundTrips: phaseRow?.roundTrips ?? 0,
      documents: phaseRow?.documents ?? 0,
      bytes: phaseRow?.bytes ?? 0,
      writeCommands: phaseRow?.writeCommands ?? 0,
      documentsWritten: phaseRow?.documentsWritten ?? 0,
      writeBytes: phaseRow?.writeBytes ?? 0,
      topCollections: phaseRow?.topCollections ?? [],
      ...(substeps ? { substeps } : {}),
      ...(explain.length > 0 ? { explain } : {}),
    };

    writeFileSync(outJson, JSON.stringify(out, null, 2));
  } finally {
    Date.now = realDateNow;
    if (client) {
      await client.close().catch(() => {});
    }
  }
}

const isMainEntry =
  typeof process.argv[1] === "string" &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  runWorker()
    .then(() => {
      process.exit(0);
    })
    .catch((error) => {
      console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
      process.exit(1);
    });
}
