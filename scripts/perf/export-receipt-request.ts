/** Exports a frozen producer turn's market request to JSON for offline replay analysis. Read-only. */
import { writeFileSync } from "node:fs";
import { MongoClient } from "mongodb";
import { decodeReceipt } from "@/lib/market/producerMarket/receiptStorage";

async function main() {
  const uri = process.env.RECEIPT_MONGO_URI;
  if (!uri) throw new Error("RECEIPT_MONGO_URI required");
  const turn = Number(process.env.REPLAY_TURN ?? 0) || undefined;
  const client = await MongoClient.connect(uri);
  const db = client.db("a-house-divided");
  const rec = turn
    ? await db.collection("producerEconomyTurns").findOne({ turn })
    : await db.collection("producerEconomyTurns").find().sort({ turn: -1 }).limit(1).next();
  if (!rec) throw new Error("no receipt found");
  console.error("receipt turn", (rec as any).turn, "status", (rec as any).status);
  const frozen: any = await decodeReceipt(db, rec as any);
  await client.close();
  const out = process.env.OUT ?? "/tmp/frozen-request.json";
  writeFileSync(out, JSON.stringify(frozen.request));
  console.error("request written to", out, "bytes", JSON.stringify(frozen.request).length);
  if (process.env.OUT_FULL) writeFileSync(process.env.OUT_FULL, JSON.stringify(frozen));
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
