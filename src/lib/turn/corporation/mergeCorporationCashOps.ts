/**
 * Collapse the corporation turn's per-document cash writes into one op each.
 *
 * Each turn many collectors push ops for the same corporation doc, and each
 * bulkWrite update rewrites the whole document, so write cost scales with op
 * count. Merging unguarded ops (`filter` exactly `{ _id }`) into one update
 * halves the count without changing the final doc.
 *
 * Guarded ops keep their own update: merging them would apply their writes
 * when the guard fails, or drop unguarded writes when it passes.
 *
 * Values apply in original order: a field written twice keeps the later value,
 * `$inc` accumulates, `$push` keeps order, `$unset` removes. A field touched
 * by both a merged and a guarded op stays unmerged unless the two writes are
 * interchangeable (both `$inc`, or both `$set` to the same value).
 */

import type { AnyBulkWriteOperation, Document } from "mongodb";

type Update = Record<string, unknown>;
type AnyOp = AnyBulkWriteOperation<Document>;

const MERGEABLE_OPERATORS = new Set(["$set", "$inc", "$push", "$unset"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date)
  );
}

/** The `_id` a single-key `{ _id }` updateOne targets, or null for any other op. */
function unguardedId(op: AnyOp): unknown | null {
  if (!("updateOne" in op)) return null;
  const filter = op.updateOne.filter as Record<string, unknown>;
  if (!isPlainObject(filter)) return null;
  const keys = Object.keys(filter);
  if (keys.length !== 1 || keys[0] !== "_id") return null;
  return filter._id;
}

/** The document an updateOne targets, whatever else its filter guards on. */
function updatedId(op: AnyOp): unknown | null {
  if (!("updateOne" in op)) return null;
  const filter = op.updateOne.filter as Record<string, unknown>;
  if (!isPlainObject(filter)) return null;
  return filter._id ?? null;
}

/** A replaceOne or pipeline update cannot be folded into a `$set`/`$inc` merge. */
function mergeableUpdate(op: AnyOp): Update | null {
  if (!("updateOne" in op)) return null;
  const update = op.updateOne.update;
  if (!isPlainObject(update)) return null;
  if (!Object.keys(update).every((operator) => MERGEABLE_OPERATORS.has(operator))) return null;
  for (const [operator, payload] of Object.entries(update)) {
    if (!isPlainObject(payload)) return null;
    if (operator === "$inc" && Object.values(payload).some((value) => typeof value !== "number")) {
      return null;
    }
    // `$slice`, `$position` and `$sort` act on the combined array, so folding
    // two pushes would change what they keep.
    if (
      operator === "$push" &&
      Object.values(payload).some(
        (value) =>
          isPlainObject(value) &&
          "$each" in value &&
          Object.keys(value).some((key) => key !== "$each")
      )
    ) {
      return null;
    }
  }
  return update;
}

type FieldWrite = { operator: string; value: unknown };
type FieldWrites = Map<string, FieldWrite>;

function isObjectIdLike(
  value: object
): value is { _bsontype: "ObjectId"; equals(other: unknown): boolean } {
  return (
    "_bsontype" in value &&
    (value as { _bsontype?: unknown })._bsontype === "ObjectId" &&
    typeof (value as { equals?: unknown }).equals === "function"
  );
}

function hasCustomToJson(value: object): boolean {
  return "toJSON" in value && typeof (value as { toJSON?: unknown }).toJSON === "function";
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (typeof left !== "object" || typeof right !== "object") return false;
  if (left instanceof Date && right instanceof Date) {
    const lt = left.getTime();
    const rt = right.getTime();
    return lt === rt || (Number.isNaN(lt) && Number.isNaN(rt));
  }
  if (isObjectIdLike(left) && isObjectIdLike(right)) {
    return left.equals(right);
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (!sameValue(left[i], right[i])) return false;
    }
    return true;
  }
  if (hasCustomToJson(left) || hasCustomToJson(right)) {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  const leftProto = Object.getPrototypeOf(left);
  const rightProto = Object.getPrototypeOf(right);
  if (
    (leftProto !== Object.prototype && leftProto !== null) ||
    (rightProto !== Object.prototype && rightProto !== null)
  ) {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftObj);
  const rightKeys = Object.keys(rightObj);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let i = 0; i < leftKeys.length; i++) {
    const key = leftKeys[i]!;
    if (!Object.prototype.hasOwnProperty.call(rightObj, key)) return false;
    if (!sameValue(leftObj[key], rightObj[key])) return false;
  }
  return true;
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Field -> operator kind and value, for conflict checks against guarded ops. */
function fieldWrites(update: Update): FieldWrites {
  const fields: FieldWrites = new Map();
  for (const [operator, payload] of Object.entries(update)) {
    if (!isPlainObject(payload)) continue;
    for (const [field, value] of Object.entries(payload)) fields.set(field, { operator, value });
  }
  return fields;
}

/** First index in sorted `paths` whose string is `>= target`. */
function lowerBound(paths: readonly string[], target: string): number {
  let lo = 0;
  let hi = paths.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (paths[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * True when one merged update names overlapping paths under different operators
 * or two overlapping paths at all ("a" and "a.b"). The server rejects such an
 * update as a conflict, where the separate ops it came from applied in sequence.
 */
function hasInternalConflict(update: Update): boolean {
  const paths: string[] = [];
  for (const payload of Object.values(update)) {
    if (!isPlainObject(payload)) continue;
    for (const key of Object.keys(payload)) paths.push(key);
  }
  if (paths.length < 2) return false;
  paths.sort(comparePaths);
  // Keep every active prefix on the stack: in code-unit order '-' (45) < '.' (46),
  // so ["a", "a-b", "a.c"] separates "a" and "a.c" across an unrelated neighbor.
  const stack: string[] = [paths[0]!];
  for (let i = 1; i < paths.length; i++) {
    const path = paths[i]!;
    while (stack.length > 0 && !path.startsWith(stack[stack.length - 1]!)) {
      stack.pop();
    }
    if (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      if (path.length === top.length || path.charCodeAt(top.length) === 46) return true;
    }
    stack.push(path);
  }
  return false;
}

/**
 * True when a merged op and any guarded op on the same document write the same
 * field in a way whose order matters.
 */
function conflictsWithGuarded(merged: Update, guarded: readonly FieldWrites[]): boolean {
  if (guarded.length === 0) return false;
  const mergedFields = fieldWrites(merged);
  const mergedPaths = [...mergedFields.keys()].sort(comparePaths);
  for (let g = 0; g < guarded.length; g++) {
    for (const [field, write] of guarded[g]!) {
      let dot = field.indexOf(".");
      while (dot !== -1) {
        if (mergedFields.has(field.slice(0, dot))) return true;
        dot = field.indexOf(".", dot + 1);
      }
      const descendantPrefix = `${field}.`;
      const descIdx = lowerBound(mergedPaths, descendantPrefix);
      if (descIdx < mergedPaths.length && mergedPaths[descIdx]!.startsWith(descendantPrefix)) {
        return true;
      }
      const ours = mergedFields.get(field);
      if (!ours) continue;
      const bothIncrement = ours.operator === "$inc" && write.operator === "$inc";
      const sameSet =
        ours.operator === "$set" && write.operator === "$set" && sameValue(ours.value, write.value);
      if (!bothIncrement && !sameSet) return true;
    }
  }
  return false;
}

type MergeState = {
  set: Record<string, unknown>;
  inc: Record<string, number>;
  push: Map<string, unknown[]>;
  unset: Map<string, unknown>;
};

function emptyState(): MergeState {
  return { set: {}, inc: {}, push: new Map(), unset: new Map() };
}

/** Apply one update onto the running state, in the order the bulkWrite would. */
function applyToState(state: MergeState, update: Update): void {
  const set = isPlainObject(update.$set) ? update.$set : {};
  const inc = isPlainObject(update.$inc) ? update.$inc : {};
  const push = isPlainObject(update.$push) ? update.$push : {};
  const unset = isPlainObject(update.$unset) ? update.$unset : {};

  for (const [field, value] of Object.entries(set)) {
    state.set[field] = value;
    state.unset.delete(field);
  }
  for (const [field, value] of Object.entries(inc)) {
    if (typeof value !== "number") continue;
    state.inc[field] = (state.inc[field] ?? 0) + value;
    state.unset.delete(field);
  }
  for (const [field, value] of Object.entries(push)) {
    const elements = isPlainObject(value) && Array.isArray(value.$each) ? value.$each : [value];
    state.push.set(field, [...(state.push.get(field) ?? []), ...elements]);
    state.unset.delete(field);
  }
  for (const [field, value] of Object.entries(unset)) {
    delete state.set[field];
    delete state.inc[field];
    state.push.delete(field);
    state.unset.set(field, value);
  }
}

function stateToUpdate(state: MergeState): Update {
  const update: Update = {};
  if (Object.keys(state.set).length > 0) update.$set = state.set;
  if (Object.keys(state.inc).length > 0) update.$inc = state.inc;
  if (state.push.size > 0) {
    const push: Record<string, unknown> = {};
    for (const [field, elements] of state.push) {
      // One push keeps its original value shape: `$push` of an array element is
      // not the same document as `$push` with `$each` over that array.
      push[field] =
        elements.length === 0
          ? { $each: [] }
          : elements.length === 1
            ? elements[0]
            : { $each: elements };
    }
    update.$push = push;
  }
  if (state.unset.size > 0) update.$unset = Object.fromEntries(state.unset);
  return update;
}

/**
 * Merge every unguarded op for one corporation into a single update, keeping
 * the position of the first one. Ops that cannot be merged safely are returned
 * in their original order and untouched.
 */
export function mergeCorporationCashOps<Op extends object>(operations: readonly Op[]): Op[] {
  const candidates = new Map<string, number[]>();
  const guardedById = new Map<string, FieldWrites[]>();
  const unbatchable = new Set<string>();
  for (let index = 0; index < operations.length; index++) {
    const op = operations[index] as AnyOp;
    const id = updatedId(op);
    if (id === null) continue;
    const key = String(id);
    const update = mergeableUpdate(op);
    if (unguardedId(op) !== null && update) {
      const list = candidates.get(key);
      if (list) list.push(index);
      else candidates.set(key, [index]);
      continue;
    }
    // Anything else on the same document has to keep its own op. A pipeline or
    // replacement update also makes the whole document unsafe to merge, since
    // its effect cannot be reasoned about field by field.
    if (update) {
      const writes = fieldWrites(update);
      const list = guardedById.get(key);
      if (list) list.push(writes);
      else guardedById.set(key, [writes]);
    } else {
      unbatchable.add(key);
    }
  }

  const replaced = new Map<number, AnyOp>();
  const dropped = new Set<number>();
  for (const [key, indexes] of candidates) {
    if (indexes.length < 2 || unbatchable.has(key)) continue;
    const state = emptyState();
    for (const index of indexes) applyToState(state, mergeableUpdate(operations[index] as AnyOp)!);
    const merged = stateToUpdate(state);
    if (Object.keys(merged).length === 0) continue;
    if (hasInternalConflict(merged)) continue;
    if (conflictsWithGuarded(merged, guardedById.get(key) ?? [])) continue;

    const first = operations[indexes[0]];
    const firstUpdate = (first as { updateOne: Record<string, unknown> }).updateOne;
    replaced.set(indexes[0], { updateOne: { ...firstUpdate, update: merged } } as unknown as AnyOp);
    for (const index of indexes.slice(1)) dropped.add(index);
  }

  if (replaced.size === 0) return [...operations];
  const out: unknown[] = [];
  for (let index = 0; index < operations.length; index++) {
    if (dropped.has(index)) continue;
    out.push(replaced.get(index) ?? operations[index]);
  }
  return out as Op[];
}
