import type { Db } from "mongodb";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

/** A company that stays clean this long has one scandal forgotten. */
export const SCANDAL_MEMORY_TURNS = TURNS_PER_YEAR;

/** Fields that record one new scandal. Merge into the update that carries out the misconduct. */
export function newScandal(turn: number) {
  return { $inc: { boardScandals: 1 }, $set: { lastBoardScandalTurn: turn } };
}

/** Forgets one scandal per clean year. Restamping the turn makes a rerun a no-op. */
export async function fadeBoardScandals(db: Db, turn: number): Promise<number> {
  const result = await corporationsCollection(db).updateMany(
    { boardScandals: { $gt: 0 }, lastBoardScandalTurn: { $lte: turn - SCANDAL_MEMORY_TURNS } },
    { $inc: { boardScandals: -1 }, $set: { lastBoardScandalTurn: turn } }
  );
  return result.modifiedCount;
}
