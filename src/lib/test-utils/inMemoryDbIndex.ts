/**
 * Index and `$in` lookup helpers for {@link InMemoryCollection}.
 *
 * Keeps `_id` and selective top-level field indexes out of the core document
 * store so large bootstrap/county suites avoid O(N) scans without complicating
 * the driver surface.
 */

import { ObjectId } from "mongodb";

export type Doc = Record<string, unknown>;

export function isPlainObject(value: unknown): value is Doc {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof ObjectId)
  );
}

export function scalarIdKey(value: unknown): string | null {
  if (value === null) return "null";
  if (typeof value === "string") return `s:${value}`;
  if (typeof value === "number" && !Number.isNaN(value)) return `n:${value}`;
  if (typeof value === "boolean") return `b:${value}`;
  if (value instanceof Date) return `d:${value.getTime()}`;
  if (value instanceof ObjectId) return `o:${value.toHexString()}`;
  return null;
}

export function candidateIdKeys(value: unknown): string[] | null {
  if (value === null || value === undefined) return ["null"];
  if (value instanceof ObjectId) {
    const hex = value.toHexString();
    return [`o:${hex}`, `s:${hex}`];
  }
  if (typeof value === "string") {
    return value.length === 24 ? [`s:${value}`, `o:${value}`] : [`s:${value}`];
  }
  if (typeof value === "number" && !Number.isNaN(value)) return [`n:${value}`];
  if (typeof value === "boolean") return [`b:${value}`];
  if (value instanceof Date) return [`d:${value.getTime()}`];
  return null;
}

interface CompiledInLookup {
  keys: Set<string>;
  fallback: unknown[];
}

let activeInLookupCache: Map<readonly unknown[], CompiledInLookup> | null = null;

function buildInLookup(operands: readonly unknown[]): CompiledInLookup {
  const keys = new Set<string>();
  const fallback: unknown[] = [];
  for (const operand of operands) {
    const key = scalarIdKey(operand);
    if (key !== null) keys.add(key);
    else fallback.push(operand);
  }
  return { keys, fallback };
}

/** Run `fn` with a shared `$in` / `$nin` compiled Set lookup cache. */
export function withQueryCache<T>(fn: () => T): T {
  if (activeInLookupCache !== null) return fn();
  activeInLookupCache = new Map();
  try {
    return fn();
  } finally {
    activeInLookupCache = null;
  }
}

export function matchesInList(
  value: unknown,
  operands: readonly unknown[],
  equalsAny: (value: unknown, operand: unknown) => boolean,
  sameValue: (a: unknown, b: unknown) => boolean
): boolean {
  if (operands.length < 4) {
    return operands.some((o) => equalsAny(value, o));
  }
  let compiled = activeInLookupCache?.get(operands);
  if (!compiled) {
    compiled = buildInLookup(operands);
    activeInLookupCache?.set(operands, compiled);
  }
  const { keys, fallback } = compiled;
  if (Array.isArray(value)) {
    for (const item of value) {
      const itemKeys = candidateIdKeys(item);
      if (itemKeys !== null && itemKeys.some((k) => keys.has(k))) return true;
      if (fallback.some((o) => !Array.isArray(o) && sameValue(item, o))) return true;
    }
    return fallback.some((o) => Array.isArray(o) && sameValue(value, o));
  }
  const valueKeys = candidateIdKeys(value);
  if (valueKeys !== null && valueKeys.some((k) => keys.has(k))) return true;
  return fallback.some((o) => sameValue(value, o));
}

const INDEX_THRESHOLD = 24;

export class CollectionIndex {
  private idIndex = new Map<string, number | number[]>();
  private nonScalarIdIndices: number[] = [];
  private fieldIndexes = new Map<string, Map<string, number[]>>();
  private idIndexValid = false;
  private indexedDocsRef: Doc[] | null = null;
  private indexedLength = 0;
  private indexedFirstDoc: Doc | undefined = undefined;
  private indexedLastDoc: Doc | undefined = undefined;

  constructor(private readonly sameValue: (a: unknown, b: unknown) => boolean) {}

  invalidate(): void {
    this.idIndexValid = false;
    this.fieldIndexes.clear();
  }

  private syncMarkers(docs: Doc[]): void {
    this.indexedDocsRef = docs;
    this.indexedLength = docs.length;
    this.indexedFirstDoc = docs[0];
    this.indexedLastDoc = docs.length > 0 ? docs[docs.length - 1] : undefined;
  }

  private isFresh(docs: Doc[]): boolean {
    if (!this.idIndexValid) return false;
    if (docs !== this.indexedDocsRef || docs.length !== this.indexedLength) return false;
    if (docs.length > 0) {
      if (docs[0] !== this.indexedFirstDoc) return false;
      if (docs[docs.length - 1] !== this.indexedLastDoc) return false;
    }
    return true;
  }

  private addDocToIdIndex(doc: Doc, index: number): void {
    const id = doc._id;
    const key = Array.isArray(id) ? null : scalarIdKey(id);
    if (key === null) {
      this.nonScalarIdIndices.push(index);
      return;
    }
    const existing = this.idIndex.get(key);
    if (existing === undefined) {
      this.idIndex.set(key, index);
    } else if (typeof existing === "number") {
      this.idIndex.set(key, [existing, index]);
    } else {
      existing.push(index);
    }
  }

  private addFieldEntry(map: Map<string, number[]>, value: unknown, index: number): void {
    if (Array.isArray(value)) {
      if (value.length === 0) return;
      for (const item of value) {
        const key = scalarIdKey(item === undefined ? null : item);
        if (key === null) continue;
        const list = map.get(key);
        if (!list) map.set(key, [index]);
        else if (list[list.length - 1] !== index) list.push(index);
      }
      return;
    }
    const key = scalarIdKey(value === undefined ? null : value);
    if (key === null) return;
    const list = map.get(key);
    if (!list) map.set(key, [index]);
    else list.push(index);
  }

  private ensureIdIndex(docs: Doc[]): void {
    if (this.isFresh(docs)) return;
    this.idIndex.clear();
    this.nonScalarIdIndices = [];
    this.fieldIndexes.clear();
    for (let i = 0; i < docs.length; i++) {
      this.addDocToIdIndex(docs[i]!, i);
    }
    this.idIndexValid = true;
    this.syncMarkers(docs);
  }

  private getOrBuildFieldIndex(docs: Doc[], field: string): Map<string, number[]> {
    this.ensureIdIndex(docs);
    let map = this.fieldIndexes.get(field);
    if (map) return map;
    map = new Map<string, number[]>();
    for (let i = 0; i < docs.length; i++) {
      this.addFieldEntry(map, docs[i]![field], i);
    }
    this.fieldIndexes.set(field, map);
    return map;
  }

  onPush(docs: Doc[], doc: Doc): void {
    const index = docs.length - 1;
    if (docs.length < INDEX_THRESHOLD) {
      this.invalidate();
      return;
    }
    if (this.idIndexValid && docs === this.indexedDocsRef && index === this.indexedLength) {
      if (
        index === 0 ||
        (docs[0] === this.indexedFirstDoc && docs[index - 1] === this.indexedLastDoc)
      ) {
        this.addDocToIdIndex(doc, index);
        for (const [field, map] of this.fieldIndexes) {
          this.addFieldEntry(map, doc[field], index);
        }
        this.syncMarkers(docs);
        return;
      }
    }
    this.invalidate();
  }

  onReplace(docs: Doc[], replaced: Doc, snap: Array<[string, unknown]> | null): void {
    if (this.isFresh(docs)) {
      this.reconcileUpdate(replaced, snap);
      this.syncMarkers(docs);
    } else {
      this.invalidate();
    }
  }

  snapshotFields(doc: Doc): Array<[string, unknown]> | null {
    if (this.fieldIndexes.size === 0) return null;
    const snap: Array<[string, unknown]> = [];
    for (const field of this.fieldIndexes.keys()) {
      snap.push([field, doc[field]]);
    }
    return snap;
  }

  reconcileUpdate(doc: Doc, snap: Array<[string, unknown]> | null): void {
    if (!snap) return;
    for (const [field, prevVal] of snap) {
      const nextVal = doc[field];
      if (prevVal === nextVal && !Array.isArray(prevVal) && !isPlainObject(prevVal)) continue;
      if (!Array.isArray(prevVal) && !Array.isArray(nextVal) && this.sameValue(prevVal, nextVal)) {
        continue;
      }
      this.fieldIndexes.delete(field);
    }
  }

  hasIdValue(docs: Doc[], id: unknown): boolean {
    if (docs.length < INDEX_THRESHOLD) {
      return docs.some((d) => this.sameValue(d._id, id));
    }
    const key = Array.isArray(id) ? null : scalarIdKey(id);
    if (key !== null) {
      this.ensureIdIndex(docs);
      const keys = candidateIdKeys(id)!;
      for (const candidateKey of keys) {
        const hit = this.idIndex.get(candidateKey);
        if (typeof hit === "number") {
          if (this.sameValue(docs[hit]?._id, id)) return true;
        } else if (hit !== undefined) {
          for (const idx of hit) {
            if (this.sameValue(docs[idx]?._id, id)) return true;
          }
        }
      }
      for (const idx of this.nonScalarIdIndices) {
        if (this.sameValue(docs[idx]?._id, id)) return true;
      }
      return false;
    }
    return docs.some((d) => this.sameValue(d._id, id));
  }

  private lookupIndicesByIdScalar(docs: Doc[], id: unknown): number[] {
    const keys = candidateIdKeys(id);
    if (keys === null) return [];
    const seen = new Set<number>();
    for (const key of keys) {
      const hit = this.idIndex.get(key);
      if (typeof hit === "number") {
        seen.add(hit);
      } else if (hit !== undefined) {
        for (const idx of hit) seen.add(idx);
      }
    }
    for (const idx of this.nonScalarIdIndices) {
      if (this.sameValue(docs[idx]?._id, id)) seen.add(idx);
    }
    return [...seen];
  }

  private extractScalarTargets(cond: unknown): unknown[] | null {
    if (!isPlainObject(cond)) {
      if (Array.isArray(cond) || cond === undefined) return null;
      return candidateIdKeys(cond) !== null ? [cond] : null;
    }
    const condKeys = Object.keys(cond);
    if (condKeys.length === 1 && condKeys[0] === "$eq") {
      const eqVal = cond.$eq;
      if (Array.isArray(eqVal) || eqVal === undefined) return null;
      return candidateIdKeys(eqVal) !== null ? [eqVal] : null;
    }
    if (condKeys.length === 1 && condKeys[0] === "$in" && Array.isArray(cond.$in)) {
      const list = cond.$in as unknown[];
      if (
        list.every(
          (item) => !Array.isArray(item) && item !== undefined && candidateIdKeys(item) !== null
        )
      ) {
        return list;
      }
    }
    return null;
  }

  private lookupFieldIndices(map: Map<string, number[]>, targets: unknown[]): number[] {
    if (targets.length === 0) return [];
    if (targets.length === 1) {
      const keys = candidateIdKeys(targets[0]);
      if (keys === null) return [];
      if (keys.length === 1) return map.get(keys[0]!) ?? [];
      const seen = new Set<number>();
      for (const k of keys) {
        for (const idx of map.get(k) ?? []) seen.add(idx);
      }
      return [...seen].sort((a, b) => a - b);
    }
    const seen = new Set<number>();
    for (const val of targets) {
      const keys = candidateIdKeys(val);
      if (keys === null) continue;
      for (const k of keys) {
        for (const idx of map.get(k) ?? []) seen.add(idx);
      }
    }
    return [...seen].sort((a, b) => a - b);
  }

  candidateIndicesForFilter(docs: Doc[], filter: Doc): number[] | null {
    if (docs.length < INDEX_THRESHOLD) return null;

    if (Object.prototype.hasOwnProperty.call(filter, "_id")) {
      const targetValues = this.extractScalarTargets(filter._id);
      if (targetValues !== null) {
        this.ensureIdIndex(docs);
        if (targetValues.length === 0) return [];
        if (targetValues.length === 1) {
          const hits = this.lookupIndicesByIdScalar(docs, targetValues[0]);
          if (hits.length > 1) hits.sort((a, b) => a - b);
          return hits;
        }
        const seen = new Set<number>();
        for (const value of targetValues) {
          for (const idx of this.lookupIndicesByIdScalar(docs, value)) {
            seen.add(idx);
          }
        }
        return [...seen].sort((a, b) => a - b);
      }
    }

    const fieldCandidates: Array<{ field: string; targets: unknown[] }> = [];
    for (const [key, cond] of Object.entries(filter)) {
      if (key === "_id" || key.startsWith("$") || key.includes(".")) continue;
      const targets = this.extractScalarTargets(cond);
      if (targets !== null) fieldCandidates.push({ field: key, targets });
    }
    if (fieldCandidates.length === 0) return null;

    this.ensureIdIndex(docs);
    const lists: number[][] = [];
    let indexedCount = 0;
    for (const entry of fieldCandidates) {
      if (this.fieldIndexes.has(entry.field)) {
        lists.push(this.lookupFieldIndices(this.fieldIndexes.get(entry.field)!, entry.targets));
        indexedCount++;
      }
    }
    if (indexedCount === 0) {
      // Prefer non-boolean, non-null targets first since they are far more selective.
      const selective = fieldCandidates.filter(
        (entry) => !entry.targets.every((v) => typeof v === "boolean" || v === null)
      );
      const chosen = (selective.length > 0 ? selective : fieldCandidates).slice(0, 2);
      for (const entry of chosen) {
        const map = this.getOrBuildFieldIndex(docs, entry.field);
        lists.push(this.lookupFieldIndices(map, entry.targets));
      }
    } else if (lists.length === 1 && lists[0]!.length > 16 && fieldCandidates.length > 1) {
      for (const entry of fieldCandidates) {
        if (this.fieldIndexes.has(entry.field)) continue;
        if (entry.targets.every((v) => typeof v === "boolean" || v === null)) continue;
        const map = this.getOrBuildFieldIndex(docs, entry.field);
        lists.push(this.lookupFieldIndices(map, entry.targets));
        break;
      }
    }

    if (lists.length === 0) return null;
    lists.sort((a, b) => a.length - b.length);
    let result = lists[0]!;
    if (result.length === 0) return [];
    if (lists.length > 1 && result.length > 4) {
      const secondSet = new Set(lists[1]!);
      result = result.filter((idx) => secondSet.has(idx));
    }
    return result;
  }
}
