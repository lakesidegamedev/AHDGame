import type { Db } from "mongodb";
import { adminLogsCollection } from "@/lib/db/repositories/adminLogs";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import type { AdminLog } from "@/lib/db/types/adminLog";
import { logger } from "@/lib/observability/logger";
import { describeSwitchChanges, diffSwitches, readSwitches } from "./rules/switchChanges";

/**
 * Record every game setting that changed since the last turn, with the turn it
 * first applied to. Comparing readings catches a change however it was made:
 * an admin page, a repair, a migration or a hand edit.
 *
 * The log row is written before the new reading is saved, so a crash between
 * the two repeats a row instead of losing one. Never fails the turn.
 */
export async function recordSwitchChanges(
  db: Db,
  config: object | null,
  turn: number
): Promise<void> {
  if (!config) return;
  try {
    const previous = (config as { switchReading?: { values?: unknown } }).switchReading?.values;
    const now = readSwitches(config);
    const firstReading = previous === undefined;
    const before = readSwitches(previous as object | undefined);
    const changes = firstReading ? [] : diffSwitches(before, now);
    if (!firstReading && changes.length === 0) return;
    const createdAt = new Date();
    await adminLogsCollection<Omit<AdminLog, "_id">>(db).insertOne({
      category: "system",
      action: "game_switches_changed",
      username: "system",
      details: firstReading
        ? `Turn ${turn}: started recording ${Object.keys(now).length} game settings`
        : `Turn ${turn}: ${describeSwitchChanges(changes)}`,
      switchChanges: firstReading ? { turn, startedFrom: now } : { turn, changes },
      createdAt,
    });
    await gameConfigCollection(db).updateOne(
      { _id: "default" },
      { $set: { switchReading: { turn, values: now } } }
    );
  } catch (error) {
    logger.warn("gameConfig", "Could not record setting changes", { turn, error: String(error) });
  }
}
