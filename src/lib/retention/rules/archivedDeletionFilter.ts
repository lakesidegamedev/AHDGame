import { BSON } from "bson";

const MAX_SNAPSHOT_CLAUSE_BYTES = 8_000_000;
const MAX_EXPRESSION_PATH_DEPTH = 24;
const MAX_SNAPSHOT_NODES = 2048;

interface TypeCheckBudget {
  checks: Record<string, unknown>[];
  nodesRemaining: number;
  bytesRemaining: number;
}

const scalarBsonTypes = new Map([
  ["Int32", "int"],
  ["Long", "long"],
  ["Double", "double"],
  ["Decimal128", "decimal"],
  ["BSONSymbol", "symbol"],
]);

const distinctScalarBsonTypes = new Set([
  "ObjectId",
  "Binary",
  "Timestamp",
  "BSONRegExp",
  "MinKey",
  "MaxKey",
]);

function collectTypeChecks(
  value: unknown,
  path: unknown,
  depth: number,
  budget: TypeCheckBudget
): boolean {
  if (depth > MAX_EXPRESSION_PATH_DEPTH || budget.nodesRemaining === 0) return false;
  budget.nodesRemaining -= 1;
  let type: string | undefined;
  if (Array.isArray(value)) {
    if (value.length > budget.nodesRemaining) return false;
    return value.every((item, index) =>
      collectTypeChecks(item, { $arrayElemAt: [path, index] }, depth + 1, budget)
    );
  }
  if (value === null) type = "null";
  else if (typeof value === "string") type = "string";
  else if (value instanceof Date || typeof value === "boolean") return true;
  else if (typeof value === "number") {
    const isInt32 =
      Number.isInteger(value) &&
      !Object.is(value, -0) &&
      value >= -2147483648 &&
      value <= 2147483647;
    type = isInt32 ? "int" : "double";
  } else if (typeof value === "object" && "_bsontype" in value) {
    if (typeof value._bsontype === "string") {
      if (distinctScalarBsonTypes.has(value._bsontype)) return true;
      type = scalarBsonTypes.get(value._bsontype);
    }
  } else if (
    typeof value === "object" &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  ) {
    const doc = value as Record<string, unknown>;
    for (const field in doc) {
      if (!Object.hasOwn(doc, field)) continue;
      const childPath = { $getField: { field: { $literal: field }, input: path } };
      if (!collectTypeChecks(doc[field], childPath, depth + 1, budget)) return false;
    }
    return true;
  }
  if (type === undefined) return false;
  const check = { $eq: [{ $type: path }, type] };
  budget.bytesRemaining -= BSON.calculateObjectSize(check) + 10;
  if (budget.bytesRemaining < 0) return false;
  budget.checks.push(check);
  return true;
}

/** Delete only unchanged identities that the verified archive actually contains. */
export function buildArchivedDeletionFilter<Snapshot extends Record<string, unknown>>(
  base: Record<string, unknown>,
  snapshots: readonly Snapshot[]
) {
  const clauses = [];
  const includedSnapshots: Snapshot[] = [];
  let bytes = 0;
  for (const snapshot of snapshots) {
    const room = MAX_SNAPSHOT_CLAUSE_BYTES - bytes;
    const snapshotBytes = BSON.calculateObjectSize(snapshot);
    if (snapshotBytes > room) continue;
    const budget = {
      checks: [],
      nodesRemaining: MAX_SNAPSHOT_NODES,
      bytesRemaining: room - snapshotBytes,
    };
    if (!collectTypeChecks(snapshot, "$$ROOT", 0, budget)) continue;
    const clause = {
      _id: snapshot._id,
      // Mongo equality admits equal numbers across BSON types. Inspect the
      // types that equality could conflate after structural equality makes its path safe to read.
      $expr: budget.checks.length
        ? { $cond: [{ $eq: ["$$ROOT", { $literal: snapshot }] }, { $and: budget.checks }, false] }
        : { $eq: ["$$ROOT", { $literal: snapshot }] },
    };
    const size = BSON.calculateObjectSize(clause);
    if (bytes + size > MAX_SNAPSHOT_CLAUSE_BYTES) continue;
    clauses.push(clause);
    includedSnapshots.push(snapshot);
    bytes += size;
  }
  return {
    filter: {
      $and: [
        ...(Array.isArray(base.$and) ? base.$and : [base]),
        clauses.length > 0 ? { $or: clauses } : { $expr: { $literal: false } },
      ],
    },
    includedSnapshots,
    deferredCount: snapshots.length - includedSnapshots.length,
  };
}

// Retained for callers that do not need to report deferred snapshots.
export function archivedDeletionFilter(
  base: Record<string, unknown>,
  snapshots: readonly Record<string, unknown>[]
): Record<string, unknown> {
  return buildArchivedDeletionFilter(base, snapshots).filter;
}
