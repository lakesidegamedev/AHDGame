import type { AnyBulkWriteOperation, Document } from "mongodb";
import { createPlannedIndexes, type IndexPlan } from "../indexPlans";
import type { Migration } from "../types";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

const COUPON_BATCH_KIND = "sovereign_coupon_funded_batch_payout";
const COUPON_BATCH_ID_RANGE = {
  $gte: "sovereign-coupon-batch:",
  $lt: "sovereign-coupon-batch;",
};

export const TREASURY_BOND_PERF_INDEX_PLANS: readonly IndexPlan[] = [
  {
    collection: "federalBudget",
    keys: { lastDefaultTurn: 1, crisisChoice: 1 },
    options: {
      name: "federalBudget_lastDefaultTurn_crisisChoice",
      partialFilterExpression: { crisisChoice: { $in: ["repudiate", "restructure"] } },
    },
  },
];

function parseCouponBatchTurn(id: string): number | undefined {
  const sep = id.lastIndexOf(":");
  if (sep <= 0) return undefined;
  const parsed = Number(id.slice(sep + 1));
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

export const migration: Migration = {
  id: "2027-01-02-treasury-bond-perf-indexes",
  description:
    "Add federalBudget recovery partial index, backfill missing kind/turn on legacy coupon batch receipts, and stamp projectionsCompletedAt on applied zero-projection batch receipts.",
  idempotent: true,
  execute: async (db, { dryRun }) => {
    const indexResult = await createPlannedIndexes(db, dryRun, TREASURY_BOND_PERF_INDEX_PLANS);
    const moves = bankMoneyMovesCollection<Document & { _id: string }>(db);

    const legacyRows = await moves
      .find(
        {
          _id: COUPON_BATCH_ID_RANGE,
          $or: [{ kind: { $exists: false } }, { turn: { $exists: false } }],
        },
        { projection: { _id: 1, kind: 1, turn: 1 } }
      )
      .toArray();
    const legacyOps: AnyBulkWriteOperation<Document & { _id: string }>[] = [];
    for (const row of legacyRows) {
      const set: Record<string, unknown> = {};
      if (row.kind === undefined) set.kind = COUPON_BATCH_KIND;
      if (row.turn === undefined) {
        const parsedTurn = parseCouponBatchTurn(String(row._id));
        if (parsedTurn !== undefined) set.turn = parsedTurn;
      }
      if (Object.keys(set).length > 0) {
        legacyOps.push({
          updateOne: {
            filter: { _id: row._id },
            update: { $set: set },
          },
        });
      }
    }

    const zeroProjectionRows = await moves
      .find(
        {
          kind: COUPON_BATCH_KIND,
          status: "applied",
          projectionsCompletedAt: { $exists: false },
          "projections.0": { $exists: false },
        },
        { projection: { _id: 1, createdAt: 1 } }
      )
      .toArray();
    const now = new Date();
    const zeroProjectionOps: AnyBulkWriteOperation<Document & { _id: string }>[] =
      zeroProjectionRows.map((row) => ({
        updateOne: {
          filter: {
            _id: row._id,
            status: "applied",
            projectionsCompletedAt: { $exists: false },
            "projections.0": { $exists: false },
          },
          update: {
            $set: {
              projectionsCompletedAt: row.createdAt instanceof Date ? row.createdAt : now,
            },
          },
        },
      }));

    if (!dryRun) {
      if (legacyOps.length > 0) await moves.bulkWrite(legacyOps, { ordered: false });
      if (zeroProjectionOps.length > 0)
        await moves.bulkWrite(zeroProjectionOps, { ordered: false });
    }

    const notes = [
      ...(indexResult.notes ?? []),
      dryRun
        ? `would backfill kind/turn on ${legacyOps.length} legacy coupon batch receipts`
        : `backfilled kind/turn on ${legacyOps.length} legacy coupon batch receipts`,
      dryRun
        ? `would stamp projectionsCompletedAt on ${zeroProjectionOps.length} zero-projection batch receipts`
        : `stamped projectionsCompletedAt on ${zeroProjectionOps.length} zero-projection batch receipts`,
    ];

    return {
      documentsScanned:
        (indexResult.documentsScanned ?? 0) + legacyRows.length + zeroProjectionRows.length,
      documentsUpdated:
        (indexResult.documentsUpdated ?? 0) +
        (dryRun ? 0 : legacyOps.length + zeroProjectionOps.length),
      notes,
    };
  },
};
