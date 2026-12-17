/** Update projections retain target proof until their journal acknowledges delivery. */
import { isDeepStrictEqual } from "node:util";
import { ObjectId, type Db, type Document, type Filter, type UpdateFilter } from "mongodb";
import { SETTLED_KEYS_CAP } from "./moneyMove";
import { reviveObjectIds } from "./settlementEncoding";
import type { TransitionProjection } from "./rules/boundary";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import {
  settlementTargetSnapshot,
  rememberSettlementTarget,
  forgetSettlementTarget,
} from "./settlementReadSnapshot";

const RECEIPT = "pendingSettlementProjection";
const REVISION = "settlementProjectionRevision";
interface Receipt {
  key: string;
  index: number;
  generation: number;
}
interface Target {
  _id: unknown;
  settledKeys?: string[];
  pendingSettlementProjection?: Receipt;
  settlementProjectionRevision?: number;
}
interface ProjectionRecord {
  applied?: boolean;
  appliedAt?: Date | null;
  receiptProtocol?: string;
  projection: TransitionProjection;
}
interface Journal {
  _id: string;
  status?: string;
  error?: string;
  projections?: ProjectionRecord[];
}
type Outcome = { ok: true; newlyApplied: boolean } | { ok: false; error: string };
type BatchCollection = "bankLoans" | "bonds";
type TargetId = string | number | ObjectId;
type Delivery = {
  frozenId: unknown;
  id: TargetId;
  receipt: Receipt;
  filter: Filter<Target>;
  update: UpdateFilter<Target> | Document[];
};
export interface LoanProjectionBatch {
  targets: Map<string, Target>;
  record: Journal;
  delivered: Array<{ id: unknown; receipt: Receipt }>;
}
interface ProjectionBatch {
  collection: BatchCollection;
  end: number;
  writes: Delivery[];
}
const targetKey = (id: unknown) => `${typeof id}:${String(id)}`;
const protectedTarget = { [RECEIPT]: 1, [REVISION]: 1 };
const targetProjection = { ...protectedTarget, settledKeys: 1 };

const projectionBatchCollection = (db: Db, collection: BatchCollection) =>
  collection === "bankLoans" ? bankLoansCollection<Target>(db) : bondsCollection<Target>(db);
const projectionBatchLookupCollection = (db: Db, collection: BatchCollection) =>
  collection === "bankLoans"
    ? bankLoansCollection<Target & { _id: TargetId }>(db)
    : bondsCollection<Target & { _id: TargetId }>(db);

/** Read every loan target before its journal; CAS guards still serialize each write. */
export async function prepareLoanProjectionBatch(
  db: Db,
  key: string,
  projections: readonly TransitionProjection[],
  existingRecord?: Journal | null
): Promise<LoanProjectionBatch | undefined> {
  const loans = projections.filter((p) => p.collection === "bankLoans" && isUpdateProjection(p));
  if (loans.length < 2 || loans.some(invalidProjectionTarget)) return undefined;
  const ids = loans
    .map((p) => reviveObjectIds(p.filter)?._id)
    .filter((id): id is string | ObjectId => typeof id === "string" || id instanceof ObjectId);
  if (ids.length !== loans.length) return undefined;
  if (new Set(ids.map(targetKey)).size !== ids.length) return undefined;
  // Only legacy projections need the bounded stamp list. Protected batches
  // retain the delivery receipt and generation until journal acknowledgement.
  const protectedOnly = existingRecord?.projections?.every(
    (row) => row.receiptProtocol === "protected_v1"
  );
  const targets = await bankLoansCollection<Target & { _id: string | ObjectId }>(db)
    .find(
      { _id: { $in: ids } },
      {
        projection: protectedOnly ? protectedTarget : targetProjection,
        batchSize: 1_000,
      }
    )
    .toArray();
  const record =
    existingRecord !== undefined
      ? existingRecord
      : await bankMoneyMovesCollection<Journal>(db).findOne(
          { _id: key },
          { projection: { projections: 1, status: 1 } }
        );
  if (!record || record.status === "rejected") return undefined;
  return {
    targets: new Map(targets.map((target) => [targetKey(target._id), target])),
    record,
    delivered: [],
  };
}

/** Receipts remain on targets until one durable journal acknowledgement covers the batch. */
export async function flushLoanProjectionBatch(
  db: Db,
  key: string,
  batch: LoanProjectionBatch | undefined
): Promise<void> {
  if (!batch?.delivered.length) return;
  const now = new Date();
  const marks = Object.fromEntries(
    batch.delivered.flatMap(({ receipt: { index } }) => [
      [`projections.${index}.applied`, true],
      [`projections.${index}.appliedAt`, now],
    ])
  );
  const ack = await bankMoneyMovesCollection<Journal>(db).updateOne(
    {
      _id: key,
      status: { $ne: "rejected" },
      $and: batch.delivered.map(({ id, receipt }) => projectionIdentity("bankLoans", id, receipt)),
    },
    { $set: marks }
  );
  if (!ack.matchedCount) throw new Error("Loan projection batch requires journal reconciliation");
  await bankLoansCollection<Target>(db).bulkWrite(
    batch.delivered.map(({ id, receipt }) => ({
      updateOne: {
        filter: { _id: id, [RECEIPT]: receipt } as Filter<Target>,
        update: { $unset: { [RECEIPT]: "" } },
      },
    }))
  );
  batch.delivered.length = 0;
}

function readBatchTargets(db: Db, collection: BatchCollection, ids: TargetId[]) {
  return projectionBatchLookupCollection(db, collection)
    .find({ _id: { $in: ids } }, { projection: protectedTarget, batchSize: 1_000 })
    .toArray();
}

/** Observe target generations before the journal CAS that reserves the frozen plan. */
export async function prepareProjectionBatches(
  db: Db,
  key: string,
  records: readonly ProjectionRecord[],
  constructionLoans?: LoanProjectionBatch
): Promise<Map<number, ProjectionBatch>> {
  const runs = new Map<number, { collection: BatchCollection; ids: TargetId[] }>();
  const byCollection = new Map<BatchCollection, Map<string, TargetId>>();
  for (let start = 0; start < records.length;) {
    const collection = records[start].projection.collection;
    if (collection !== "bonds" && !(constructionLoans && collection === "bankLoans")) {
      start++;
      continue;
    }
    const ids = new Map<string, TargetId>();
    for (let index = start; index < records.length; index++) {
      const row = records[index];
      const projection = row.projection;
      if (
        projection.collection !== collection ||
        row.applied ||
        row.appliedAt ||
        row.receiptProtocol !== "protected_v1" ||
        !isUpdateProjection(projection) ||
        invalidProjectionTarget(projection)
      )
        break;
      const id = reviveObjectIds(projection.filter)!._id as TargetId;
      if (ids.has(targetKey(id))) break;
      ids.set(targetKey(id), id);
    }
    if (ids.size >= 2) {
      runs.set(start, { collection, ids: [...ids.values()] });
      const cohort = byCollection.get(collection) ?? new Map<string, TargetId>();
      for (const [k, id] of ids) cohort.set(k, id);
      byCollection.set(collection, cohort);
    }
    start += Math.max(1, ids.size);
  }
  const snapshots = new Map(
    await Promise.all(
      [...byCollection].map(async ([collection, ids]) => {
        if (collection === "bankLoans" && constructionLoans)
          return [collection, constructionLoans.targets] as const;
        const rows = await readBatchTargets(db, collection, [...ids.values()]);
        return [collection, new Map(rows.map((row) => [targetKey(row._id), row]))] as const;
      })
    )
  );
  return new Map(
    [...runs].map(([start, { collection, ids }]) => {
      const targets = snapshots.get(collection)!;
      const writes = ids.flatMap((id, offset) => {
        const index = start + offset;
        const row = targets.get(targetKey(id));
        if (!row || row.pendingSettlementProjection) return [];
        const write = planDelivery(key, index, records[index].projection, row);
        return write ? [write] : [];
      });
      return [start, { collection, end: start + ids.length, writes }];
    })
  );
}

/** Only a matching receipt proves delivery when an unordered cohort has CAS misses. */
export async function flushProjectionBatch(
  db: Db,
  key: string,
  batch: ProjectionBatch
): Promise<Set<number>> {
  if (!batch.writes.length) return new Set();
  const target = projectionBatchCollection(db, batch.collection);
  for (const { id } of batch.writes) forgetSettlementTarget(db, "projection", batch.collection, id);
  const written = await target.bulkWrite(
    batch.writes.map(({ filter, update }) => ({ updateOne: { filter, update } })),
    { ordered: false }
  );
  let delivered = batch.writes;
  if (written.modifiedCount !== delivered.length) {
    const rows = await projectionBatchLookupCollection(db, batch.collection)
      .find({ _id: { $in: delivered.map(({ id }) => id) } }, { projection: { [RECEIPT]: 1 } })
      .toArray();
    const byId = new Map(rows.map((row) => [targetKey(row._id), row.pendingSettlementProjection]));
    delivered = delivered.filter(({ id, receipt }) =>
      isDeepStrictEqual(byId.get(targetKey(id)), receipt)
    );
  }
  if (!delivered.length) return new Set();

  const now = new Date();
  const journal = bankMoneyMovesCollection<Journal>(db);
  const scope = { _id: key, status: { $ne: "rejected" } };
  let acknowledged = false;
  // A fresh construction book usually starts with a long uninterrupted run
  // of loans. Match each target in order and mark just that prefix. Leave
  // any later bank totals or collateral releases for their own receipts.
  if (
    batch.collection === "bankLoans" &&
    delivered.length >= 64 &&
    delivered.every(({ receipt }, index) => receipt.index === index)
  ) {
    const count = delivered.length;
    const prefix = {
      $slice: [{ $cond: [{ $isArray: "$projections" }, "$projections", []] }, count],
    };
    const ack = await journal.updateOne(
      {
        ...scope,
        $expr: {
          $eq: [
            {
              $map: {
                input: prefix,
                as: "row",
                in: ["$$row.projection.collection", "$$row.projection.filter._id"],
              },
            },
            { $literal: delivered.map(({ frozenId }) => [batch.collection, frozenId]) },
          ],
        },
      },
      [
        {
          $set: {
            projections: {
              $concatArrays: [
                {
                  $map: {
                    input: prefix,
                    as: "row",
                    in: { $mergeObjects: ["$$row", { applied: true, appliedAt: now }] },
                  },
                },
                { $slice: ["$projections", count, { $size: "$projections" }] },
              ],
            },
          },
        },
      ]
    );
    acknowledged = ack.matchedCount === 1;
  }
  // Keep the individual checks for sparse deliveries and equivalent id encodings.
  if (!acknowledged) {
    const marks = Object.fromEntries(
      delivered.flatMap(({ receipt: { index } }) => [
        [`projections.${index}.applied`, true],
        [`projections.${index}.appliedAt`, now],
      ])
    );
    const ack = await journal.updateOne(
      {
        ...scope,
        $and: delivered.map(({ id, receipt }) => projectionIdentity(batch.collection, id, receipt)),
      },
      { $set: marks }
    );
    if (!ack.matchedCount) throw new Error("Projection batch requires journal reconciliation");
  }
  await projectionBatchLookupCollection(db, batch.collection).bulkWrite(
    delivered.map(({ id, receipt }) => ({
      updateOne: {
        filter: { _id: id, [RECEIPT]: receipt },
        update: { $unset: { [RECEIPT]: "" } },
      },
    })),
    { ordered: false }
  );
  return new Set(delivered.map(({ receipt }) => receipt.index));
}

const reserved = (path: string) =>
  [RECEIPT, REVISION, "settledKeys", "_id"].some((p) => path === p || path.startsWith(`${p}.`));
function reservedGuard(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([key, child]) =>
      [RECEIPT, REVISION, "settledKeys"].some((p) => key === p || key.startsWith(`${p}.`)) ||
      reservedGuard(child)
  );
}
export function isUpdateProjection(projection: TransitionProjection): boolean {
  return Boolean(projection.update || projection.pipelineUpdate);
}
function hasStableTarget(projection: TransitionProjection): boolean {
  const id = reviveObjectIds(projection.filter)?._id;
  return typeof id === "string" || typeof id === "number" || id instanceof ObjectId;
}
/** Preserve selector callers while freezing the exact target before claiming money. */
export async function bindProjectionTargets(
  db: Db,
  key: string,
  projections: TransitionProjection[]
): Promise<
  { projections: TransitionProjection[] } | { error: string; status?: "rejected" | "partial" }
> {
  if (!projections.some((p) => isUpdateProjection(p) && !hasStableTarget(p)))
    return { projections };
  const existing = await bankMoneyMovesCollection<Journal>(db).findOne(
    { _id: key },
    { projection: { projections: 1, status: 1, error: 1 } }
  );
  if (existing?.status === "rejected")
    return {
      error: existing.error ?? "Original projection binding was rejected",
      status: "rejected",
    };
  if (existing && !existing.projections)
    return {
      error: "Existing journal has no frozen projection plan; reconciliation is required",
      status: "partial",
    };
  if (existing?.projections) {
    const original = existing.projections.map((p) => p.projection);
    if (original.some((p) => isUpdateProjection(p) && !hasStableTarget(p)))
      return {
        error: "Legacy projection selector has no frozen target; reconciliation is required",
        status: "partial",
      };
    return { projections: original };
  }
  const bound: TransitionProjection[] = [];
  for (const projection of projections) {
    if (!isUpdateProjection(projection) || hasStableTarget(projection)) {
      bound.push(projection);
      continue;
    }
    if (!projection.filter) return { error: "Update projection has no target selector" };
    const filter = reviveObjectIds(projection.filter) as Document;
    const target = await db
      .collection(projection.collection)
      .findOne(filter, { projection: { _id: 1 } });
    if (!target) return { error: `projection "${projection.note}" matched no document` };
    bound.push({ ...projection, filter: { ...filter, _id: target._id } });
  }
  return { projections: bound };
}

export function invalidProjectionTarget(projection: TransitionProjection): boolean {
  if (!isUpdateProjection(projection)) return false;
  if (projection.insert || (projection.update && projection.pipelineUpdate)) return true;
  const filter = reviveObjectIds(projection.filter) as Document | undefined;
  const id = filter?._id;
  if (!(typeof id === "string" || typeof id === "number" || id instanceof ObjectId)) return true;
  if (reservedGuard(filter)) return true;
  if (projection.pipelineUpdate) {
    return (
      projection.pipelineUpdate.length === 0 ||
      projection.pipelineUpdate.some((stage) => {
        const entries = Object.entries(stage);
        if (entries.length !== 1 || entries[0][0] !== "$set") return true;
        const fields = entries[0][1];
        return (
          !fields ||
          typeof fields !== "object" ||
          Array.isArray(fields) ||
          Object.keys(fields).some(reserved)
        );
      })
    );
  }
  return Object.entries(projection.update!).some(
    ([operator, fields]) =>
      !operator.startsWith("$") ||
      !fields ||
      typeof fields !== "object" ||
      Object.entries(fields).some(
        ([path, value]) =>
          reserved(path) || (operator === "$rename" && typeof value === "string" && reserved(value))
      )
  );
}

function projectionIdentity(collection: string, id: unknown, receipt: Receipt) {
  const path = `projections.${receipt.index}`;
  return {
    [`${path}.projection.collection`]: collection,
    ...(id instanceof ObjectId
      ? {
          $or: [
            { [`${path}.projection.filter._id`]: id },
            { [`${path}.projection.filter._id`]: { $eq: { $oid: id.toHexString() } } },
          ],
        }
      : { [`${path}.projection.filter._id`]: id }),
  };
}

async function acknowledge(
  db: Db,
  collection: string,
  id: unknown,
  receipt: Receipt
): Promise<void> {
  const journal = bankMoneyMovesCollection<Journal>(db);
  const path = `projections.${receipt.index}`;
  const now = new Date();
  const ack = await journal.updateOne(
    {
      _id: receipt.key,
      status: { $ne: "rejected" },
      [`${path}.applied`]: { $ne: true },
      ...projectionIdentity(collection, id, receipt),
    },
    { $set: { [`${path}.applied`]: true, [`${path}.appliedAt`]: now } }
  );
  if (!ack.matchedCount) {
    const saved = await journal.findOne(
      { _id: receipt.key },
      { projection: { projections: 1, status: 1 } }
    );
    const projection = saved?.projections?.[receipt.index];
    if (
      saved?.status === "rejected" ||
      !projection?.applied ||
      projection.projection.collection !== collection ||
      !isDeepStrictEqual(reviveObjectIds(projection.projection.filter)?._id, id)
    )
      throw new Error("Projection target outcome requires journal reconciliation");
  }
  await db
    .collection<Target>(collection)
    .updateOne({ _id: id, [RECEIPT]: receipt } as Filter<Target>, { $unset: { [RECEIPT]: "" } });
}

function planDelivery(
  key: string,
  index: number,
  projection: TransitionProjection,
  current: Target
): Delivery | undefined {
  const revision = current.settlementProjectionRevision ?? 0;
  if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER)
    return undefined;
  const filter = reviveObjectIds(projection.filter) as Document;
  const update = reviveObjectIds(projection.update) as Document | undefined;
  const pipeline = reviveObjectIds(projection.pipelineUpdate);
  const stamp = `${key}#${index}`;
  const receipt: Receipt = { key, index, generation: revision + 1 };
  const guard = {
    _id: filter._id,
    [RECEIPT]: { $exists: false },
    [REVISION]: Object.hasOwn(current, REVISION)
      ? current.settlementProjectionRevision
      : { $exists: false },
  };
  return {
    id: filter._id,
    frozenId: projection.filter?._id,
    receipt,
    filter: { $and: [filter, guard] } as Filter<Target>,
    update: pipeline
      ? [
          ...pipeline,
          {
            $set: {
              [REVISION]: revision + 1,
              [RECEIPT]: { $literal: receipt },
              settledKeys: {
                $slice: [
                  { $concatArrays: [{ $ifNull: ["$settledKeys", []] }, { $literal: [stamp] }] },
                  -SETTLED_KEYS_CAP,
                ],
              },
            },
          },
        ]
      : ({
          ...update,
          $inc: { ...update?.$inc, [REVISION]: 1 },
          $set: { ...update?.$set, [RECEIPT]: receipt },
          $push: { ...update?.$push, settledKeys: { $each: [stamp], $slice: -SETTLED_KEYS_CAP } },
        } as UpdateFilter<Target>),
  };
}

/** Read target before journal so a delayed writer cannot reuse a consumed generation. */
export async function applyProtectedProjection(
  db: Db,
  key: string,
  index: number,
  projection: TransitionProjection,
  batch?: LoanProjectionBatch,
  readSnapshot?: { epoch: number; record: Journal | null }
): Promise<Outcome> {
  // Mongo counts negative array positions from the end. Journal slots are zero-based.
  if (!Number.isInteger(index) || index < 0 || index > 0x7fffffff)
    return { ok: false, error: "Projection is missing from its original journal" };
  if (invalidProjectionTarget(projection))
    return {
      ok: false,
      error: "Update projection requires a stable target id and unreserved fields",
    };
  const filter = reviveObjectIds(projection.filter) as Document;
  const target = db.collection<Target>(projection.collection);
  const journal = bankMoneyMovesCollection<Journal>(db);
  const id = { _id: filter._id } as Filter<Target>;
  const stamp = `${key}#${index}`;
  // bounded-cas-retry(maxAttempts=5): Reload after a competing projection consumes a target generation.
  for (let attempt = 0; attempt < 5; attempt++) {
    const cached = attempt === 0 && projection.collection === "bankLoans" ? batch : undefined;
    const previous =
      attempt === 0
        ? settlementTargetSnapshot<Target>(db, "projection", projection.collection, filter._id)
        : undefined;
    const current = cached
      ? cached.targets.get(targetKey(filter._id))
      : previous
        ? previous.value
        : await target.findOne(id, {
            projection: targetProjection,
          });
    const record =
      cached?.record ??
      (previous && readSnapshot && previous.epoch <= readSnapshot.epoch
        ? readSnapshot.record
        : undefined);
    let saved: ProjectionRecord | undefined;
    if (record !== undefined) {
      saved = record?.projections?.[index];
    } else {
      // The final bank credit can follow hundreds of loans. Read only the
      // original projection this target must match, still after its generation.
      const fresh = await journal.findOne<Journal & { selected?: ProjectionRecord }>(
        { _id: key },
        { projection: { selected: { $arrayElemAt: ["$projections", index] } } }
      );
      // In-memory collections may return the original, unprojected journal.
      saved = fresh?.selected ?? fresh?.projections?.[index];
    }
    if (!saved) return { ok: false, error: "Projection is missing from its original journal" };
    const originalFilter = reviveObjectIds(saved.projection.filter) as Document | undefined;
    if (
      saved.projection.collection !== projection.collection ||
      !isDeepStrictEqual(originalFilter?._id, filter._id) ||
      invalidProjectionTarget(saved.projection)
    )
      return { ok: false, error: "Projection target differs from its original journal" };
    const receipt = current?.pendingSettlementProjection;
    if (receipt) {
      await acknowledge(db, projection.collection, filter._id, receipt);
      forgetSettlementTarget(db, "projection", projection.collection, filter._id);
      if (receipt.key === key && receipt.index === index) return { ok: true, newlyApplied: false };
      continue;
    }
    if (saved.applied || saved.appliedAt) return { ok: true, newlyApplied: false };
    if (!current)
      return { ok: false, error: `projection "${projection.note}" matched no document` };
    if (saved.receiptProtocol !== "protected_v1") {
      if (!current.settledKeys?.includes(stamp))
        return {
          ok: false,
          error:
            "Legacy pending projection has no surviving target proof; reconciliation is required",
        };
      await acknowledge(db, projection.collection, filter._id, { key, index, generation: 0 });
      return { ok: true, newlyApplied: false };
    }
    const delivery = planDelivery(key, index, saved.projection, current);
    if (!delivery) return { ok: false, error: "Projection target has an invalid generation" };
    forgetSettlementTarget(db, "projection", projection.collection, filter._id);
    const write = await target.updateOne(delivery.filter, delivery.update);
    if (write.matchedCount) {
      if (batch && projection.collection === "bankLoans")
        batch.delivered.push({ id: filter._id, receipt: delivery.receipt });
      else {
        await acknowledge(db, projection.collection, filter._id, delivery.receipt);
        rememberSettlementTarget(db, "projection", projection.collection, filter._id, {
          _id: filter._id,
          settlementProjectionRevision: delivery.receipt.generation,
          settledKeys: [...(current.settledKeys ?? []), stamp].slice(-SETTLED_KEYS_CAP),
        });
      }
      return { ok: true, newlyApplied: true };
    }
  }
  return {
    ok: false,
    error: `projection "${projection.note}" did not match its original guard; retry after reconciliation`,
  };
}
