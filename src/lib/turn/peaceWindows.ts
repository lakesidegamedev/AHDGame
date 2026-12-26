import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { assertPreloadedSettlementWorld, readIdleTurnSettlement } from "./generalTenure";
import type { Db, Filter } from "mongodb";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import { getConflictsCollection } from "@/lib/db/collections/conflicts";
import { resolveConflict } from "@/lib/military/resolveConflict";

/**
 * Resolve every won war whose dictate window has lapsed, as a white peace.
 *
 * A real sweep, not lazy expiry: nothing forces anyone to open a conflict
 * document, so a victor who never logs in would leave a won war stuck in
 * `terms_pending` forever. Runs every tick regardless of activity.
 */
export async function resolvePeaceWindows(
  db: Db,
  currentTurn: number,
  expectedWorldId?: string
): Promise<{ resolved: number }> {
  const phase = "peace-window-expiry";
  const due: Filter<ConflictDoc> = {
    status: "terms_pending",
    "termsWindow.closesTurn": { $lte: currentTurn },
  };
  if (!(await getConflictsCollection(db).findOne(due, { projection: { _id: 1 } }))) {
    return (
      (await readIdleTurnSettlement<{ resolved: number }>(
        db,
        phase,
        currentTurn,
        expectedWorldId
      )) ?? { resolved: 0 }
    );
  }
  return withTurnValueSettlement(db, phase, currentTurn, async (db) => {
    await assertPreloadedSettlementWorld(db, expectedWorldId);
    return settlePeaceWindows(db, currentTurn, due);
  });
}

async function claimExpiredPeaceWindow(
  db: Db,
  conflict: ConflictDoc,
  currentTurn: number
): Promise<boolean> {
  const settlement = {
    term: { kind: "indemnity" as const, amount: 0, payer: conflict.termsWindow!.target },
    path: "dictated" as const,
    imposedBy: conflict.termsWindow!.imposer,
    target: conflict.termsWindow!.target,
    turn: currentTurn,
  };
  const claimed = await getConflictsCollection(db).updateOne(
    { _id: conflict._id, status: "terms_pending" },
    {
      $set: {
        status: "resolved" as const,
        settlement,
      },
    }
  );
  if (claimed.modifiedCount !== 1) return false;
  conflict.settlement = settlement;
  return true;
}

async function settlePeaceWindows(
  db: Db,
  currentTurn: number,
  due: Filter<ConflictDoc>
): Promise<{ resolved: number }> {
  const lapsed = await getConflictsCollection(db).find(due).toArray();

  const valid = lapsed.filter(
    (conflict) =>
      conflict.termsWindow &&
      (conflict.termsWindow.victor === "A" || conflict.termsWindow.victor === "B")
  );
  if (!valid.length) return { resolved: 0 };
  let resolved = 0;
  for (const conflict of valid) {
    if (!(await claimExpiredPeaceWindow(db, conflict, currentTurn))) continue;
    await resolveConflict(db, conflict, conflict.termsWindow!.victor, currentTurn, {
      endingType: "expiry",
    });
    resolved++;
  }

  return { resolved };
}
