import { createHash } from "node:crypto";
import { MongoBulkWriteError, ObjectId, type Db } from "mongodb";
import type { CorporationHistory } from "@/lib/db/types";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";

/** First publication owns the settled facts; replay cannot append or restate them. */
export async function publishCorporateTurnHistory(
  db: Db,
  rows: Omit<CorporationHistory, "_id">[]
): Promise<void> {
  if (!rows.length) return;
  const history = corporationHistoryCollection(db);
  const turns = [...new Set(rows.map((row) => row.turn))];
  const existing = await history
    .find(
      { corporationId: { $in: rows.map((row) => row.corporationId) }, turn: { $in: turns } },
      { projection: { corporationId: 1, turn: 1 } }
    )
    .toArray();
  const keyOf = (row: Pick<CorporationHistory, "corporationId" | "turn">) =>
    `${row.corporationId}:${row.turn}`;
  const published = new Set(existing.map(keyOf));
  const pending = new Map<string, CorporationHistory>();
  for (const row of rows) {
    const key = keyOf(row);
    if (published.has(key) || pending.has(key)) continue;
    pending.set(key, {
      ...row,
      _id: new ObjectId(
        createHash("sha256").update(`corporation-history:${key}`).digest("hex").slice(0, 24)
      ),
    });
  }
  if (!pending.size) return;
  const docs = [...pending.values()];
  try {
    await history.insertMany(docs, { ordered: false });
  } catch (error) {
    if (!(error instanceof MongoBulkWriteError)) throw error;
    const writeErrors = Array.isArray(error.writeErrors) ? error.writeErrors : [error.writeErrors];
    if (
      !writeErrors.length ||
      writeErrors.some((entry) => entry.code !== 11000) ||
      error.result.getWriteConcernError()
    )
      throw error;
    const winners = await history
      .find(
        {
          corporationId: { $in: docs.map((row) => row.corporationId) },
          turn: { $in: turns },
        },
        { projection: { corporationId: 1, turn: 1 } }
      )
      .toArray();
    const keys = new Set(winners.map(keyOf));
    if (docs.some((row) => !keys.has(keyOf(row)))) throw error;
  }
}
