/**
 * Read-only single-turn producer replay exporter.
 *
 * Extracts ONLY one turn's `producerEconomyTurns` receipt (`frozen.request`)
 * into a compact `.request.json.gz` file (~3-5 MB) so `producer-economy-replay.ts`
 * can benchmark and CPU-profile `advanceProducerEconomy` offline without
 * restoring a full multi-hundred-GB MongoDB backup.
 *
 * Usage:
 *   MONGODB_URI=<read-only-uri> npx tsx scripts/perf/export-producer-replay.ts \
 *     [--turn 717] [--db a-house-divided] [--out /tmp/turn-717.request.json.gz]
 */
import { pathToFileURL } from "node:url";
import { MongoClient } from "mongodb";
import { decodeReceipt } from "@/lib/market/producerMarket/receiptStorage";
import { parseFlagValue, writeReplayRequestFile } from "./producer-economy-replay";

async function main() {
  const uri = process.env.MONGODB_URI ?? "";
  if (!uri) throw new Error("MONGODB_URI is required");
  const dbName = parseFlagValue(process.argv, "--db") ?? "a-house-divided";
  const turnArg = parseFlagValue(process.argv, "--turn");
  const requestedTurn = turnArg !== undefined ? Number(turnArg) : undefined;
  if (requestedTurn !== undefined && (!Number.isInteger(requestedTurn) || requestedTurn <= 0)) {
    throw new Error(`Invalid --turn value: ${turnArg}`);
  }

  const client = await MongoClient.connect(uri, { readPreference: "secondaryPreferred" });
  try {
    const db = client.db(dbName);
    const col = db.collection("producerEconomyTurns");
    const rec =
      requestedTurn !== undefined
        ? await col.findOne({ turn: requestedTurn })
        : await col.findOne({ status: "settled" }, { sort: { turn: -1 } });
    if (!rec) {
      throw new Error(
        requestedTurn !== undefined
          ? `No producerEconomyTurns receipt found for turn ${requestedTurn}`
          : "No settled producerEconomyTurns receipt found"
      );
    }
    const turn = Number(rec.turn);
    const outPath = parseFlagValue(process.argv, "--out") ?? `/tmp/turn-${turn}.request.json.gz`;

    const decodeStart = performance.now();
    const frozen = (await decodeReceipt(db, rec as never)) as { request?: unknown };
    const decodeMs = Math.round(performance.now() - decodeStart);
    if (!frozen?.request) {
      throw new Error(`Decoded receipt for turn ${turn} does not contain a request payload`);
    }

    const { rawBytes, writtenBytes } = writeReplayRequestFile(outPath, frozen.request);
    console.log(
      JSON.stringify({
        turn,
        db: dbName,
        out: outPath,
        decodeMs,
        rawMB: Number((rawBytes / (1024 * 1024)).toFixed(2)),
        writtenMB: Number((writtenBytes / (1024 * 1024)).toFixed(2)),
      })
    );
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
