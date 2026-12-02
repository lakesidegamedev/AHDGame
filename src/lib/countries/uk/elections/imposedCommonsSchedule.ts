import type { Db } from "mongodb";
import type { Election } from "@/lib/db/types";
import { electionsCollection } from "@/lib/db/repositories/elections";

/** Recover legacy pins from the exact cancellation batch that created each snap. */
export async function recoverImposedCommonsCloses(
  db: Db,
  snaps: Election[],
  endTimeToTurn: (endTime: Date) => number
): Promise<Map<string, number>> {
  const missing = snaps.filter(
    (e) =>
      e.electionType === "snap_commons" &&
      e.imposedSnap &&
      !e.imposedCommonsNoPriorSchedule &&
      e.preservedCommonsCloseTurn == null &&
      e.createdAt &&
      e.state
  );
  if (!missing.length) return new Map();
  const rows = await electionsCollection(db)
    .find(
      {
        status: "cancelled",
        countryId: "UK",
        electionType: "commons",
        state: { $in: missing.map((e) => e.state) },
        updatedAt: { $in: missing.map((e) => e.createdAt) },
      },
      { projection: { state: 1, updatedAt: 1, endTurn: 1, endTime: 1, shiftedScheduleEndTurn: 1 } }
    )
    .toArray();
  const result = new Map<string, number>();
  for (const snap of missing) {
    const matching = rows.filter(
      (e) => e.state === snap.state && +new Date(e.updatedAt) === +new Date(snap.createdAt)
    );
    if (matching.length !== 1) continue;
    const row = matching[0];
    const close =
      row.shiftedScheduleEndTurn ??
      row.endTurn ??
      (row.endTime ? endTimeToTurn(row.endTime) : undefined);
    if (close != null) result.set(snap._id.toString(), close);
  }
  return result;
}
