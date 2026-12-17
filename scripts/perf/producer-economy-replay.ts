/**
 * Replays a settled turn's producer economy offline and prints stage timings
 * and content digests, so a speedup can be shown to leave the result
 * byte-identical. Reads the stored receipt only; writes nothing.
 *
 *   MONGODB_URI=mongodb://127.0.0.1:<port>/... REPLAY_TURN=<n> \
 *     npx tsx scripts/perf/producer-economy-replay.ts
 *
 * Local databases only. Set SKIP_ADVANCE=1 to time receipt encoding alone.
 * REQUEST=<request.json|request.json.gz> [RUNS=n] [RESULT_OUT=<file>]
 * [--profile <out.cpuprofile>] replays an exported request without a database;
 * compare digests across revisions.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { MongoClient } from "mongodb";
import { decodeReceipt, encodeReceipt } from "@/lib/market/producerMarket/receiptStorage";
import { advanceProducerEconomy } from "@/lib/market/producerMarket/production";

const sha = (v: unknown) => encodeReceipt(v).digest;
type Request = Parameters<typeof advanceProducerEconomy>[0];

export function parseFlagValue(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1 || index + 1 >= argv.length) return undefined;
  return argv[index + 1];
}

export function readReplayRequestText(filePath: string): string {
  if (filePath.endsWith(".gz")) {
    return gunzipSync(readFileSync(filePath)).toString("utf8");
  }
  return readFileSync(filePath, "utf8");
}

export function writeReplayRequestFile(
  filePath: string,
  request: unknown
): { rawBytes: number; writtenBytes: number } {
  const json = JSON.stringify(request);
  const rawBytes = Buffer.byteLength(json, "utf8");
  if (filePath.endsWith(".gz")) {
    const compressed = gzipSync(json, { level: 6 });
    writeFileSync(filePath, compressed);
    return { rawBytes, writtenBytes: compressed.byteLength };
  }
  writeFileSync(filePath, json, "utf8");
  return { rawBytes, writtenBytes: rawBytes };
}

/** A stored request cannot carry the plant-to-country function; rebuild it from the wage payee scope. */
function withPlantCountries(request: Request): Request {
  const country = new Map(
    request.producers.map((p) => {
      try {
        return [p.id, String((JSON.parse(p.labourRecipientAccountId) as unknown[])[2] ?? "")];
      } catch {
        return [p.id, ""];
      }
    })
  );
  return { ...request, countryOfProducer: (id: string) => country.get(id) || undefined };
}

async function runWithOptionalCpuProfile<T>(
  profilePath: string | undefined,
  fn: () => T
): Promise<T> {
  if (!profilePath) return fn();
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.start");
    const result = fn();
    const { profile } = await session.post("Profiler.stop");
    writeFileSync(profilePath, JSON.stringify(profile), "utf8");
    console.log("cpu profile written", profilePath);
    return result;
  } finally {
    session.disconnect();
  }
}

async function replayRequestFile(path: string, profilePath?: string) {
  const text = readReplayRequestText(path);
  const runs = Math.max(1, Number(process.env.RUNS ?? 1));
  for (let run = 0; run < runs; run++) {
    const request = withPlantCountries(JSON.parse(text) as Request);
    const timings: Record<string, unknown> = {};
    const t = performance.now();
    const cpu = process.cpuUsage();
    const result = await runWithOptionalCpuProfile(run === 0 ? profilePath : undefined, () =>
      advanceProducerEconomy(request, undefined, timings)
    );
    const used = process.cpuUsage(cpu);
    console.log(
      `run ${run + 1} advance ms`,
      Math.round(performance.now() - t),
      "cpu ms",
      Math.round((used.user + used.system) / 1000)
    );
    console.log(JSON.stringify(timings));
    console.log("result digest", sha(result));
    if (run === 0 && process.env.RESULT_OUT)
      writeFileSync(process.env.RESULT_OUT, JSON.stringify(result));
  }
}

function isLocalMongoUri(uri: string): boolean {
  if (!uri.startsWith("mongodb://")) return false;
  const afterScheme = uri.slice("mongodb://".length);
  const authority = afterScheme.split("/")[0] ?? "";
  const hostPart = authority.includes("@")
    ? authority.slice(authority.lastIndexOf("@") + 1)
    : authority;
  const host = hostPart.split(":")[0] ?? "";
  return host === "127.0.0.1" || host === "localhost";
}

async function main() {
  const profilePath = parseFlagValue(process.argv, "--profile");
  if (process.env.REQUEST) return replayRequestFile(process.env.REQUEST, profilePath);
  const uri = process.env.MONGODB_URI ?? "";
  if (!isLocalMongoUri(uri)) throw new Error("Refusing to run against a non-local database.");
  const client = await MongoClient.connect(uri);
  const db = client.db("a-house-divided");
  const turn = Number(process.env.REPLAY_TURN ?? 774);
  const rec = await db.collection("producerEconomyTurns").findOne({ turn });
  let t = performance.now();
  const frozen = (await decodeReceipt(db, rec as never)) as { request: Request };
  console.log("decode ms", Math.round(performance.now() - t));
  await client.close();
  const timings: Record<string, unknown> = {};
  t = performance.now();
  if (process.env.SKIP_ADVANCE !== "1") {
    const result = await runWithOptionalCpuProfile(profilePath, () =>
      advanceProducerEconomy(frozen.request, undefined, timings)
    );
    console.log("advance ms", Math.round(performance.now() - t));
    console.log(JSON.stringify(timings));
    console.log("result digest", sha(result));
  }
  t = performance.now();
  const enc = encodeReceipt(frozen);
  console.log(
    "encode ms",
    Math.round(performance.now() - t),
    "digest",
    enc.digest,
    "chunks",
    enc.chunks.length
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
