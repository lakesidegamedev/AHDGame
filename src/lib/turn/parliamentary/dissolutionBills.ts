/**
 * Lower-chamber dissolution. failInProgressBills lapses bills still before
 * the dissolved chamber.
 */
import { captureBillStatusChanged } from "@/lib/analytics/billStatusAnalytics";
import type { Db, Document } from "mongodb";
import type { BillStatus } from "@/lib/db/types";
import type { CountryId } from "@/lib/constants/countries";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { billsCollection } from "@/lib/db/repositories/bills";

/**
 * Non-terminal bill statuses that are cleared when the lower chamber
 * dissolves. Explicitly excludes `enrolled` and `cabinet_review` — those
 * are "past the lower chamber" and survive dissolution.
 *
 * Exported because `mergeCountry` composes its whole-country lapse list from
 * this one (plus the past-the-chamber statuses a COUNTRY dissolution also
 * overtakes) — one taxonomy, not two hand-maintained copies.
 */
export const LOWER_CHAMBER_FAIL_STATUSES: BillStatus[] = [
  "proposed",
  "active",
  "passed_origin",
  "active_other",
  "active_both",
  "override_shugiin",
  "veto_override",
  "vetoed",
];

/**
 * Fails in-progress bills whose `currentChamber` equals the country's
 * lower-chamber key. Bills currently in the upper chamber (US Senate,
 * UK Lords, JP Sangiin), in JP cabinet_review, or enrolled are preserved.
 * Returns number of bills failed.
 */
export async function failInProgressBills(
  db: Db,
  countryId: CountryId,
  now: Date
): Promise<number> {
  const offices = await loadRuntimeCountryOffices(db, countryId);
  const lowerChamberKey = offices.config.legislature.lowerChamber.key;
  if (!lowerChamberKey) return 0;

  const telemetryBills = await billsCollection(db)
    .find(
      { countryId, currentChamber: lowerChamberKey, status: { $in: LOWER_CHAMBER_FAIL_STATUSES } },
      { projection: { status: 1, category: 1, "provisions.type": 1 } }
    )
    .toArray()
    .catch(() => []);
  const result = await billsCollection<Document>(db).updateMany(
    {
      countryId,
      currentChamber: lowerChamberKey,
      status: { $in: LOWER_CHAMBER_FAIL_STATUSES },
    },
    { $set: { status: "failed", failedAt: now, updatedAt: now } }
  );
  if (result.modifiedCount > 0 && telemetryBills.length > 0) {
    const [committed, gameState] = await Promise.all([
      billsCollection(db)
        .find(
          { _id: { $in: telemetryBills.map((bill) => bill._id) }, status: "failed", failedAt: now },
          { projection: { _id: 1 } }
        )
        .toArray()
        .catch(() => []),
      gameStateCollection<{ _id: string; currentTurn?: number }>(db)
        .findOne({ _id: "current" }, { projection: { currentTurn: 1 } })
        .catch(() => null),
    ]);
    const committedIds = new Set(committed.map((bill) => bill._id.toString()));
    await Promise.all(
      telemetryBills
        .filter((bill) => committedIds.has(bill._id.toString()))
        .map((bill) =>
          captureBillStatusChanged({
            db,
            billId: bill._id.toString(),
            fromStatus: bill.status,
            toStatus: "failed",
            scope: "national",
            chamber: lowerChamberKey,
            category: bill.category,
            provisionFamily: bill.provisions?.[0]?.type,
            nationId: countryId,
            turn: gameState?.currentTurn ?? 0,
          })
        )
    );
  }

  return result.modifiedCount;
}
