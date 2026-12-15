/**
 * A small in-memory stand-in for the driver, for tests that need STATE.
 *
 * `mockDb` returns stubs and asserts on calls, which cannot catch a leak:
 * every individual write looks correct and the hole is in the arithmetic
 * between them. This stores documents and applies updates for real, and
 * throws on unsupported query syntax rather than silently matching nothing.
 */

import { BSON, MongoServerError, ObjectId } from "mongodb";

type Doc = Record<string, unknown>;
type Update = Doc | Doc[];
const REMOVE_FIELD = Symbol("Mongo $REMOVE");

function isPlainObject(value: unknown): value is Doc {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof ObjectId)
  );
}

const UNSAFE_PATH_PARTS = new Set(["__proto__", "prototype", "constructor"]);

function safePathParts(path: string): string[] {
  const parts = path.split(".");
  if (parts.some((part) => UNSAFE_PATH_PARTS.has(part))) {
    throw new Error(`inMemoryDb: unsafe document path "${path}"`);
  }
  return parts;
}

/** A container a dotted path can descend into: a plain object, or an array by index. */
type Container = Doc | unknown[];

function isContainer(value: unknown): value is Container {
  return isPlainObject(value) || Array.isArray(value);
}

function readPart(cur: Container, part: string): unknown {
  if (Array.isArray(cur)) {
    return /^\d+$/.test(part) ? cur[Number(part)] : undefined;
  }
  return cur[part];
}

function writePart(cur: Container, part: string, value: unknown): void {
  if (Array.isArray(cur)) {
    if (!/^\d+$/.test(part)) {
      throw new Error(`inMemoryDb: cannot set non-numeric key "${part}" on an array`);
    }
    cur[Number(part)] = value;
    return;
  }
  cur[part] = value;
}

function getPath(doc: Doc, path: string): unknown {
  let cur: unknown = doc;
  for (const part of safePathParts(path)) {
    if (!isContainer(cur)) return undefined;
    cur = readPart(cur, part);
  }
  return cur;
}

/**
 * Mongo semantics for dotted paths: `a.0.b` descends into an array element,
 * as it does on the server. The first version replaced any array on the path
 * with an empty object, which silently corrupted a journal record's
 * projection list and made "projection 1 applied" vanish.
 */
function setPath(doc: Doc, path: string, value: unknown): void {
  const parts = safePathParts(path);
  let cur: Container = doc;
  for (let i = 0; i < parts.length - 1; i += 1) {
    let next = readPart(cur, parts[i]);
    if (!isContainer(next)) {
      next = /^\d+$/.test(parts[i + 1]) ? [] : {};
      writePart(cur, parts[i], next);
    }
    cur = next as Container;
  }
  writePart(cur, parts[parts.length - 1], value);
}

function unsetPath(doc: Doc, path: string): void {
  const parts = safePathParts(path);
  let cur: Container = doc;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const next = readPart(cur, parts[i]);
    if (!isContainer(next)) return;
    cur = next;
  }
  if (Array.isArray(cur)) {
    if (/^\d+$/.test(parts[parts.length - 1])) cur[Number(parts[parts.length - 1])] = null;
    return;
  }
  delete cur[parts[parts.length - 1]];
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof ObjectId && b instanceof ObjectId) return a.equals(b);
  if (a instanceof ObjectId && typeof b === "string") return a.toString() === b;
  if (b instanceof ObjectId && typeof a === "string") return b.toString() === a;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (
    (typeof a === "object" && a !== null && "_bsontype" in a) ||
    (typeof b === "object" && b !== null && "_bsontype" in b)
  ) {
    return Buffer.from(BSON.serialize({ value: a })).equals(
      Buffer.from(BSON.serialize({ value: b }))
    );
  }
  if (a === b) return true;
  // Mongo matches an embedded document or array by VALUE, which is what a
  // compare-and-swap filter (`{ lineOfCredit: <the doc we read> }`) relies on.
  // Reference equality here silently matched nothing and made every such
  // guarded write look like a lost race.
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => sameValue(item, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ak = Object.keys(a);
    const bk = Object.keys(b);
    if (ak.length !== bk.length) return false;
    return ak.every((k) => k in b && sameValue(a[k], (b as Doc)[k]));
  }
  return false;
}

/**
 * Equality the way Mongo reads it against an array field: the whole array, or
 * any one element. `{ tags: "x" }` matches `{ tags: ["x", "y"] }`, and
 * `{ tags: { $ne: "x" } }` does not.
 */
function equalsAny(value: unknown, operand: unknown): boolean {
  // Mongo equality against null also matches a missing field. This applies to
  // scalar equality and to the equality members consumed by $eq and $in.
  if (value === undefined && operand === null) return true;
  if (Array.isArray(value) && !Array.isArray(operand)) {
    return value.some((item) => sameValue(item, operand));
  }
  return sameValue(value, operand);
}

/** Range operators compare like with like: numbers, strings, dates or ObjectIds. */
function orderedCompare(
  value: unknown,
  operand: unknown,
  test: (a: number | string, b: number | string) => boolean
): boolean {
  if (typeof value === "number" && typeof operand === "number") return test(value, operand);
  if (typeof value === "string" && typeof operand === "string") return test(value, operand);
  if (value instanceof Date && operand instanceof Date)
    return test(value.getTime(), operand.getTime());
  if (value instanceof ObjectId && operand instanceof ObjectId)
    return test(value.toHexString(), operand.toHexString());
  return false;
}

function scalarIdKey(value: unknown): string | null {
  if (value === null) return "null";
  if (typeof value === "string") return `s:${value}`;
  if (typeof value === "number" && !Number.isNaN(value)) return `n:${value}`;
  if (typeof value === "boolean") return `b:${value}`;
  if (value instanceof Date) return `d:${value.getTime()}`;
  if (value instanceof ObjectId) return `o:${value.toHexString()}`;
  return null;
}

function candidateIdKeys(value: unknown): string[] | null {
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

function matchesInList(value: unknown, operands: readonly unknown[]): boolean {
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
      if (itemKeys !== null) {
        if (itemKeys.some((k) => keys.has(k))) return true;
      }
      if (fallback.some((o) => !Array.isArray(o) && sameValue(item, o))) return true;
    }
    return fallback.some((o) => Array.isArray(o) && sameValue(value, o));
  }
  const valueKeys = candidateIdKeys(value);
  if (valueKeys !== null && valueKeys.some((k) => keys.has(k))) return true;
  return fallback.some((o) => sameValue(value, o));
}

function withQueryCache<T>(fn: () => T): T {
  if (activeInLookupCache !== null) return fn();
  activeInLookupCache = new Map();
  try {
    return fn();
  } finally {
    activeInLookupCache = null;
  }
}

function matchesCondition(value: unknown, condition: unknown): boolean {
  if (isPlainObject(condition)) {
    const keys = Object.keys(condition);
    if (keys.some((k) => k.startsWith("$"))) {
      return keys.every((op) => {
        const operand = condition[op];
        switch (op) {
          case "$eq":
            return equalsAny(value, operand);
          case "$ne":
            return !equalsAny(value, operand);
          case "$gte":
            return orderedCompare(value, operand, (a, b) => a >= b);
          case "$gt":
            return orderedCompare(value, operand, (a, b) => a > b);
          case "$lte":
            return orderedCompare(value, operand, (a, b) => a <= b);
          case "$lt":
            return orderedCompare(value, operand, (a, b) => a < b);
          case "$in":
            return matchesInList(value, operand as unknown[]);
          case "$elemMatch":
            return (
              Array.isArray(value) &&
              value.some((item) => isPlainObject(item) && matchesFilter(item, operand as Doc))
            );
          case "$nin":
            return !matchesInList(value, operand as unknown[]);
          case "$exists":
            return (value !== undefined) === Boolean(operand);
          case "$size":
            return Array.isArray(value) && value.length === operand;
          case "$regex": {
            if (typeof value !== "string") return false;
            const flags =
              typeof condition["$options"] === "string"
                ? condition["$options"]
                : operand instanceof RegExp
                  ? operand.flags
                  : "";
            const source = operand instanceof RegExp ? operand.source : String(operand);
            return new RegExp(source, flags).test(value);
          }
          // A modifier consumed by $regex above, never a test in its own right.
          // Returning true here is correct rather than permissive: `every` still
          // requires the sibling $regex to match.
          case "$options":
            return true;
          case "$not":
            return !matchesCondition(value, operand);
          case "$type": {
            const aliases = Array.isArray(operand) ? operand : [operand];
            return aliases.some((alias) => {
              switch (alias) {
                case "number":
                case 1:
                case 16:
                case 18:
                  return typeof value === "number";
                case "string":
                case 2:
                  return typeof value === "string";
                case "bool":
                case 8:
                  return typeof value === "boolean";
                case "array":
                case 4:
                  return Array.isArray(value);
                case "date":
                case 9:
                  return value instanceof Date;
                case "null":
                case 10:
                  return value === null;
                case "object":
                case 3:
                  return isPlainObject(value);
                default:
                  throw new Error(`inMemoryDb: unsupported $type alias ${String(alias)}`);
              }
            });
          }
          default:
            throw new Error(`inMemoryDb: unsupported operator ${op}`);
        }
      });
    }
  }
  return equalsAny(value, condition);
}

/** Tiny aggregation-expression evaluator, enough for the `$expr` guards. */
function evalExpr(expr: unknown, doc: Doc, variables: Doc = {}): unknown {
  if (expr === "$$ROOT") return doc;
  if (expr === "$REMOVE" || expr === "$$REMOVE") return REMOVE_FIELD;
  if (typeof expr === "string" && expr.startsWith("$$")) return getPath(variables, expr.slice(2));
  if (typeof expr === "string" && expr.startsWith("$")) return getPath(doc, expr.slice(1));
  if (Array.isArray(expr)) return expr.map((item) => evalExpr(item, doc, variables));
  if (!isPlainObject(expr)) return expr;
  const entry = Object.entries(expr)[0];
  if (!entry) return expr;
  const [op, rawArgs] = entry;
  if (op === "$literal") return rawArgs;
  if (op === "$cond" && Array.isArray(rawArgs)) {
    return evalExpr(rawArgs[evalExpr(rawArgs[0], doc, variables) ? 1 : 2], doc, variables);
  }
  if (op === "$map" && isPlainObject(rawArgs)) {
    const rows = evalExpr(rawArgs.input, doc, variables);
    if (!Array.isArray(rows)) throw new Error("inMemoryDb: expected array for $map");
    const variable = typeof rawArgs.as === "string" ? rawArgs.as : "this";
    return rows.map((row) => evalExpr(rawArgs.in, doc, { ...variables, [variable]: row }));
  }
  if (op === "$reduce" && isPlainObject(rawArgs)) {
    const rows = evalExpr(rawArgs.input, doc, variables);
    if (rows == null) return null;
    if (!Array.isArray(rows)) throw new Error("inMemoryDb: expected array for $reduce");
    let value = evalExpr(rawArgs.initialValue, doc, variables);
    for (const row of rows) {
      value = evalExpr(rawArgs.in, doc, { ...variables, value, this: row });
    }
    return value;
  }
  if (op === "$filter" && isPlainObject(rawArgs)) {
    const rows = evalExpr(rawArgs.input, doc, variables);
    if (!Array.isArray(rows)) throw new Error("inMemoryDb: expected array for $filter");
    const variable = typeof rawArgs.as === "string" ? rawArgs.as : "this";
    return rows.filter((row) =>
      Boolean(evalExpr(rawArgs.cond, doc, { ...variables, [variable]: row }))
    );
  }
  if (op === "$let" && isPlainObject(rawArgs)) {
    const vars = isPlainObject(rawArgs.vars) ? rawArgs.vars : {};
    const scoped = { ...variables };
    for (const [name, expression] of Object.entries(vars)) {
      scoped[name] = evalExpr(expression, doc, variables);
    }
    return evalExpr(rawArgs.in, doc, scoped);
  }
  if (op === "$mergeObjects") {
    const parts = Array.isArray(rawArgs) ? rawArgs : [rawArgs];
    return parts.reduce<Doc>(
      (merged, value) => ({ ...merged, ...(evalExpr(value, doc, variables) as Doc) }),
      {}
    );
  }
  if (!op.startsWith("$")) {
    return Object.fromEntries(
      Object.entries(expr).map(([key, value]) => [key, evalExpr(value, doc, variables)])
    );
  }
  if (op === "$unsetField" && isPlainObject(rawArgs)) {
    const value = evalExpr(rawArgs.input, doc, variables);
    const field = evalExpr(rawArgs.field, doc, variables);
    if (!isPlainObject(value) || typeof field !== "string")
      throw new Error("inMemoryDb: invalid $unsetField input");
    const next = { ...value };
    delete next[field];
    return next;
  }
  const args = Array.isArray(rawArgs)
    ? rawArgs.map((a) => evalExpr(a, doc, variables))
    : [evalExpr(rawArgs, doc, variables)];
  switch (op) {
    case "$objectToArray":
      return isPlainObject(args[0]) ? Object.entries(args[0]).map(([k, v]) => ({ k, v })) : [];
    case "$sum":
      return (Array.isArray(rawArgs) ? args : [args[0]].flat())
        .filter((value): value is number => typeof value === "number")
        .reduce((sum, value) => sum + value, 0);
    case "$size":
      if (!Array.isArray(args[0])) throw new Error("inMemoryDb: expected array for $size");
      return args[0].length;
    case "$concatArrays":
      if (args.some((arg) => !Array.isArray(arg))) throw new Error("inMemoryDb: expected arrays");
      return args.flat();
    case "$setUnion": {
      if (args.some((arg) => !Array.isArray(arg)))
        throw new Error("inMemoryDb: expected arrays for $setUnion");
      const union: unknown[] = [];
      for (const array of args as unknown[][]) {
        for (const value of array)
          if (!union.some((existing) => sameValue(existing, value))) union.push(value);
      }
      return union;
    }
    case "$slice": {
      if (!Array.isArray(args[0])) throw new Error("inMemoryDb: expected an array to slice");
      if (args.length === 2) {
        const n = args[1] as number;
        return n < 0 ? args[0].slice(n) : args[0].slice(0, n);
      }
      return args[0].slice(args[1] as number, (args[1] as number) + (args[2] as number));
    }
    case "$toString":
      return args[0] === undefined || args[0] === null ? null : String(args[0]);
    case "$and":
      return args.every(Boolean);
    case "$or":
      return args.some(Boolean);
    case "$not":
      return !args[0];
    case "$gte":
      return (args[0] as number) >= (args[1] as number);
    case "$gt":
      return (args[0] as number) > (args[1] as number);
    case "$lte":
      return (args[0] as number) <= (args[1] as number);
    case "$lt":
      return (args[0] as number) < (args[1] as number);
    case "$eq":
      return sameValue(args[0], args[1]);
    case "$ne":
      return !sameValue(args[0], args[1]);
    case "$in":
      return Array.isArray(args[1]) && args[1].some((value) => sameValue(value, args[0]));
    case "$add":
      return args.reduce((sum: number, a) => sum + ((a as number) ?? 0), 0);
    case "$subtract":
      return ((args[0] as number) ?? 0) - ((args[1] as number) ?? 0);
    case "$multiply":
      return args.reduce((prod: number, a) => prod * ((a as number) ?? 0), 1);
    case "$divide":
      if (args[1] === 0) throw new Error("inMemoryDb: division by zero");
      return args[0] == null || args[1] == null ? null : (args[0] as number) / (args[1] as number);
    case "$floor":
      return args[0] == null ? null : Math.floor(args[0] as number);
    case "$max":
      return Math.max(...args.map((a) => (a as number) ?? 0));
    case "$min":
      return Math.min(...args.map((a) => (a as number) ?? 0));
    case "$ifNull":
      return args[0] === undefined || args[0] === null ? args[1] : args[0];
    case "$abs":
      return typeof args[0] === "number" ? Math.abs(args[0]) : null;
    case "$objectToArray": {
      const value = args[0];
      if (value == null) return null;
      if (!isPlainObject(value)) throw new Error("inMemoryDb: $objectToArray requires an object");
      return Object.entries(value).map(([k, v]) => ({ k, v }));
    }
    case "$arrayToObject": {
      const value = args[0];
      if (value == null) return null;
      if (!Array.isArray(value)) throw new Error("inMemoryDb: $arrayToObject requires an array");
      return Object.fromEntries(
        value.map((entry) => {
          if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string")
            return entry;
          if (isPlainObject(entry) && typeof entry.k === "string" && "v" in entry)
            return [entry.k, entry.v];
          throw new Error("inMemoryDb: invalid $arrayToObject entry");
        })
      );
    }
    case "$isNumber":
      return typeof args[0] === "number";
    case "$type": {
      const value = args[0];
      if (value === undefined) return "missing";
      if (value === null) return "null";
      if (typeof value === "string") return "string";
      if (typeof value === "boolean") return "bool";
      if (typeof value === "number") return Number.isInteger(value) ? "int" : "double";
      if (value instanceof Date) return "date";
      if (value instanceof ObjectId) return "objectId";
      if (Array.isArray(value)) return "array";
      return "object";
    }
    default:
      throw new Error(`inMemoryDb: unsupported expression operator ${op}`);
  }
}

/**
 * Every value a dotted path can resolve to, expanding arrays Mongo-style: a
 * segment against an array fans out to each element's traversal. Without this
 * a filter like `{ "shareholders.corporationId": id }` silently matched
 * nothing (the path dead-ended at the array), which is exactly the
 * match-nothing-while-lying failure mode this harness exists to prevent.
 */
function getPathValues(doc: Doc, path: string): unknown[] {
  let values: unknown[] = [doc];
  for (const part of safePathParts(path)) {
    const next: unknown[] = [];
    for (const value of values) {
      if (Array.isArray(value)) {
        if (/^\d+$/.test(part)) {
          const element = value[Number(part)];
          if (element !== undefined) next.push(element);
        } else {
          for (const element of value) {
            if (!isContainer(element)) continue;
            const resolved = readPart(element, part);
            if (resolved !== undefined) next.push(resolved);
          }
        }
      } else if (isContainer(value)) {
        const resolved = readPart(value, part);
        if (resolved !== undefined) next.push(resolved);
      }
    }
    values = next;
  }
  return values;
}

function matchesFilter(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === "$or") return (condition as Doc[]).some((sub) => matchesFilter(doc, sub));
    if (key === "$and") return (condition as Doc[]).every((sub) => matchesFilter(doc, sub));
    if (key === "$nor") return !(condition as Doc[]).some((sub) => matchesFilter(doc, sub));
    if (key === "$expr") return Boolean(evalExpr(condition, doc));
    // The unexpanded read first, so whole-array equality keeps its current
    // meaning; then every array-expanded traversal, so dotted paths into
    // arrays match when ANY element does.
    if (matchesCondition(getPath(doc, key), condition)) return true;
    return getPathValues(doc, key).some((value) => matchesCondition(value, condition));
  });
}

/**
 * Resolve the positional `$` in update paths (`holders.$.units`) to the index
 * of the first array element the filter matched, as the server does. Only the
 * dotted form (`holders.fundId`) and `$elemMatch` on the array are supported;
 * anything else throws rather than silently writing the wrong element.
 */
function resolvePositional(doc: Doc, update: Update, filter: Doc | undefined): Update {
  if (Array.isArray(update)) return update;
  const needs = Object.values(update).some(
    (fields) => isPlainObject(fields) && Object.keys(fields).some((k) => /\.\$(\.|$)/.test(k))
  );
  if (!needs) return update;
  const indexFor = (arrayPath: string): number => {
    const array = getPath(doc, arrayPath);
    if (!Array.isArray(array))
      throw new Error(`inMemoryDb: positional "${arrayPath}" is not an array`);
    const prefix = `${arrayPath}.`;
    const conditions: Doc = {};
    const collect = (row: Doc): void => {
      for (const [key, condition] of Object.entries(row)) {
        if (key === "$and" && Array.isArray(condition)) {
          for (const branch of condition) if (isPlainObject(branch)) collect(branch);
        } else if (key.startsWith(prefix)) {
          conditions[key.slice(prefix.length)] = condition;
        } else if (key === arrayPath && isPlainObject(condition) && "$elemMatch" in condition) {
          Object.assign(conditions, (condition as { $elemMatch: Doc }).$elemMatch);
        }
      }
    };
    collect(filter ?? {});
    if (Object.keys(conditions).length === 0) {
      throw new Error(`inMemoryDb: positional "${arrayPath}.$" needs a filter on that array`);
    }
    const index = array.findIndex(
      (element) => isContainer(element) && matchesFilter(element as Doc, conditions)
    );
    if (index < 0) throw new Error(`inMemoryDb: positional "${arrayPath}.$" matched no element`);
    return index;
  };
  const resolved: Doc = {};
  for (const [op, fields] of Object.entries(update)) {
    if (!isPlainObject(fields)) {
      resolved[op] = fields;
      continue;
    }
    const next: Doc = {};
    for (const [path, value] of Object.entries(fields)) {
      const match = /^(.*?)\.\$(\.|$)/.exec(path);
      next[match ? path.replace(`${match[1]}.$`, `${match[1]}.${indexFor(match[1])}`) : path] =
        value;
    }
    resolved[op] = next;
  }
  return resolved as Update;
}

function applyUpdate(doc: Doc, update: Update): void {
  if (Array.isArray(update)) {
    for (const stage of update) {
      const entries = Object.entries(stage);
      if (entries.length === 1 && entries[0][0] === "$unset") {
        const paths = Array.isArray(entries[0][1]) ? entries[0][1] : [entries[0][1]];
        for (const path of paths) {
          if (typeof path !== "string") throw new Error("Invalid pipeline $unset path");
          unsetPath(doc, path);
        }
        continue;
      }
      if (entries.length !== 1 || entries[0][0] !== "$set") {
        throw new Error(`inMemoryDb: unsupported update pipeline stage ${entries[0]?.[0]}`);
      }
      // All expressions in one stage read the same input document. Only the
      // following stage sees these writes, matching Mongo's pipeline semantics.
      const values = Object.entries(entries[0][1] as Doc).map(
        ([path, expression]) => [path, clone(evalExpr(expression, doc))] as const
      );
      for (const [path, value] of values) {
        if (value === REMOVE_FIELD) unsetPath(doc, path);
        else setPath(doc, path, value);
      }
    }
    return;
  }
  for (const [op, fields] of Object.entries(update)) {
    if (op === "$set") {
      for (const [path, value] of Object.entries(fields as Doc)) setPath(doc, path, value);
    } else if (op === "$inc") {
      for (const [path, value] of Object.entries(fields as Doc)) {
        const current = getPath(doc, path);
        setPath(doc, path, (typeof current === "number" ? current : 0) + (value as number));
      }
    } else if (op === "$mul") {
      for (const [path, value] of Object.entries(fields as Doc)) {
        const current = getPath(doc, path);
        // Mongo treats a missing field as 0 for $mul, not as 1.
        setPath(doc, path, (typeof current === "number" ? current : 0) * (value as number));
      }
    } else if (op === "$unset") {
      for (const path of Object.keys(fields as Doc)) unsetPath(doc, path);
    } else if (op === "$setOnInsert") {
      // Only meaningful on upsert, handled by the caller below.
    } else if (op === "$push") {
      for (const [path, value] of Object.entries(fields as Doc)) {
        const current = getPath(doc, path);
        const base = Array.isArray(current) ? [...current] : [];
        if (isPlainObject(value) && "$each" in value) {
          const spec = value as { $each: unknown[]; $slice?: number };
          let next = [...base, ...spec.$each];
          if (typeof spec.$slice === "number") {
            next = spec.$slice < 0 ? next.slice(spec.$slice) : next.slice(0, spec.$slice);
          }
          setPath(doc, path, next);
        } else {
          setPath(doc, path, [...base, value]);
        }
      }
    } else if (op === "$addToSet") {
      for (const [path, value] of Object.entries(fields as Doc)) {
        const current = getPath(doc, path);
        const base = Array.isArray(current) ? [...current] : [];
        const values = isPlainObject(value) && "$each" in value ? value.$each : [value];
        for (const item of values as unknown[]) {
          if (!base.some((existing) => sameValue(existing, item))) base.push(item);
        }
        setPath(doc, path, base);
      }
    } else if (op === "$pull") {
      // Selector form only (`$pull: { path: { field: condition } }`): drop every
      // array element matching ALL selector fields, conditions evaluated as a
      // query the way the server does (`{ id: { $in: [...] } }`). Pulling an
      // absent element is a no-op, which is what makes pull-then-credit legs
      // replay-safe.
      for (const [path, selector] of Object.entries(fields as Doc)) {
        const current = getPath(doc, path);
        if (current === undefined) continue;
        if (!Array.isArray(current)) {
          throw new Error(`inMemoryDb: $pull target "${path}" is not an array`);
        }
        if (!isPlainObject(selector)) {
          setPath(
            doc,
            path,
            current.filter((item) => !sameValue(item, selector))
          );
          continue;
        }
        setPath(
          doc,
          path,
          current.filter(
            (item) =>
              !(Object.keys(selector).some((key) => key.startsWith("$"))
                ? matchesCondition(item, selector)
                : isPlainObject(item) && matchesFilter(item as Doc, selector))
          )
        );
      }
    } else if (op === "$max") {
      for (const [path, value] of Object.entries(fields as Doc)) {
        const current = getPath(doc, path);
        if (current === undefined || (value as number) > (current as number)) {
          setPath(doc, path, value);
        }
      }
    } else if (op === "$min") {
      for (const [path, value] of Object.entries(fields as Doc)) {
        const current = getPath(doc, path);
        if (current === undefined || (value as number) < (current as number)) {
          setPath(doc, path, value);
        }
      }
    } else {
      throw new Error(`inMemoryDb: unsupported update operator ${op}`);
    }
  }
}

/**
 * Deep copy that preserves ObjectId and Date.
 *
 * `structuredClone` turns an ObjectId into a plain object, which silently makes
 * every id filter miss. A test harness that quietly matches nothing is worse
 * than no harness, so this is hand-rolled.
 */
/**
 * Build the starting document for an upsert from its filter, the way the server
 * does: every top-level equality condition becomes a field, and a document that
 * named no `_id` gets one assigned, because readers that key on `_id` must see
 * the same thing they would against a real driver.
 *
 * Shared by `updateOne`, `findOneAndUpdate` and `replaceOne` so the three cannot
 * drift apart on what an upserted document starts out as.
 */
function seedFromFilter(filter: Doc): Doc {
  const seed: Doc = {};
  for (const [key, condition] of Object.entries(filter)) {
    if (!key.startsWith("$") && !isPlainObject(condition)) setPath(seed, key, condition);
  }
  if (seed._id === undefined) seed._id = new ObjectId();
  return seed;
}

function clone<T>(value: T): T {
  if (value instanceof ObjectId) return new ObjectId(value.toHexString()) as unknown as T;
  if (value instanceof Date) return new Date(value.getTime()) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => clone(v)) as unknown as T;
  if (isPlainObject(value)) {
    const out: Doc = {};
    for (const [key, inner] of Object.entries(value)) out[key] = clone(inner);
    return out as unknown as T;
  }
  return value;
}

function unsetPathRecursive(cur: unknown, parts: string[], index: number): void {
  if (index >= parts.length || !isContainer(cur)) return;
  const part = parts[index]!;
  if (Array.isArray(cur)) {
    if (isIndexSegment(part)) {
      const idx = Number(part);
      if (index === parts.length - 1) cur[idx] = null;
      else unsetPathRecursive(cur[idx], parts, index + 1);
      return;
    }
    for (const item of cur) unsetPathRecursive(item, parts, index);
    return;
  }
  if (index === parts.length - 1) {
    delete cur[part];
    return;
  }
  unsetPathRecursive(cur[part], parts, index + 1);
}

function isIndexSegment(part: string): boolean {
  if (part.length === 0) return false;
  for (let i = 0; i < part.length; i++) {
    const code = part.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

const DROPPED_SLOT = Symbol("droppedProjectionSlot");

function compactProjectedArrays(value: unknown): void {
  if (Array.isArray(value)) {
    let write = 0;
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (item === DROPPED_SLOT) continue;
      compactProjectedArrays(item);
      value[write++] = item;
    }
    value.length = write;
    return;
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      compactProjectedArrays(value[key]);
    }
  }
}

type SliceSpec = number | [number, number];

function getSliceSpec(value: unknown): SliceSpec | null {
  if (!isPlainObject(value) || !("$slice" in value)) return null;
  const spec = value.$slice;
  if (typeof spec === "number" && Number.isFinite(spec)) return spec;
  if (
    Array.isArray(spec) &&
    spec.length === 2 &&
    typeof spec[0] === "number" &&
    typeof spec[1] === "number"
  ) {
    return [spec[0], spec[1]];
  }
  return null;
}

function sliceArray(arr: unknown[], spec: SliceSpec): unknown[] {
  if (typeof spec === "number") {
    if (spec === 0) return [];
    return spec > 0 ? arr.slice(0, spec) : arr.slice(spec);
  }
  const [skip, limit] = spec;
  const boundedLimit = Math.max(0, limit);
  const start = skip >= 0 ? skip : Math.max(0, arr.length + skip);
  return arr.slice(start, start + boundedLimit);
}

function copyProjectedPath(
  source: Doc,
  target: Doc,
  parts: string[],
  index: number,
  sliceSpec: SliceSpec | null = null
): boolean {
  const key = parts[index]!;
  if (!(key in source) || source[key] === undefined) return false;
  const val = source[key];
  if (index === parts.length - 1) {
    target[key] =
      sliceSpec !== null && Array.isArray(val) ? clone(sliceArray(val, sliceSpec)) : clone(val);
    return true;
  }
  if (Array.isArray(val)) {
    const existingArr = target[key];
    const arr: unknown[] = Array.isArray(existingArr)
      ? existingArr
      : val.map((item) => (isPlainObject(item) ? {} : Array.isArray(item) ? [] : DROPPED_SLOT));
    if (!Array.isArray(existingArr)) target[key] = arr;
    for (let i = 0; i < val.length; i++) {
      const item = val[i];
      const slot = arr[i];
      if (isPlainObject(item) && isPlainObject(slot)) {
        copyProjectedPath(item, slot, parts, index + 1, sliceSpec);
      } else if (Array.isArray(item) && Array.isArray(slot)) {
        copyProjectedPathIntoArray(item, slot, parts, index + 1, sliceSpec);
      }
    }
    return true;
  }
  if (!isPlainObject(val)) return false;
  const existing = target[key];
  if (isPlainObject(existing)) {
    return copyProjectedPath(val, existing, parts, index + 1, sliceSpec);
  }
  const sub: Doc = {};
  if (!copyProjectedPath(val, sub, parts, index + 1, sliceSpec)) return false;
  target[key] = sub;
  return true;
}

function copyProjectedPathIntoArray(
  sourceArr: unknown[],
  targetArr: unknown[],
  parts: string[],
  index: number,
  sliceSpec: SliceSpec | null = null
): void {
  if (targetArr.length === 0 && sourceArr.length > 0) {
    for (const item of sourceArr) {
      targetArr.push(isPlainObject(item) ? {} : Array.isArray(item) ? [] : DROPPED_SLOT);
    }
  }
  for (let i = 0; i < sourceArr.length; i++) {
    const item = sourceArr[i];
    const slot = targetArr[i];
    if (isPlainObject(item) && isPlainObject(slot)) {
      copyProjectedPath(item, slot, parts, index, sliceSpec);
    } else if (Array.isArray(item) && Array.isArray(slot)) {
      copyProjectedPathIntoArray(item, slot, parts, index, sliceSpec);
    }
  }
}

function applySliceInPlace(doc: Doc, path: string, spec: SliceSpec): void {
  if (!path.includes(".")) {
    const current = doc[path];
    if (Array.isArray(current)) doc[path] = sliceArray(current, spec);
    return;
  }
  const current = getPath(doc, path);
  if (Array.isArray(current)) setPath(doc, path, sliceArray(current, spec));
}

function materializeRow(doc: Doc, projection?: Doc): Doc {
  if (!projection) return clone(doc);
  const entries = Object.entries(projection);
  if (entries.length === 0) return clone(doc);
  const isInclusion = entries.some(([, v]) => v === 1 || v === true);
  if (!isInclusion) {
    const onlyIdToggle = entries.every(([k]) => k === "_id");
    if (!onlyIdToggle) {
      const out = clone(doc);
      for (const [k, v] of entries) {
        if (v === 0 || v === false) {
          if (!k.includes(".")) unsetPath(out, k);
          else unsetPathRecursive(out, safePathParts(k), 0);
        } else {
          const sliceSpec = getSliceSpec(v);
          if (sliceSpec !== null) applySliceInPlace(out, k, sliceSpec);
        }
      }
      return out;
    }
    if (projection._id === 0 || projection._id === false) {
      const out = clone(doc);
      delete out._id;
      return out;
    }
    return clone(doc);
  }
  const out: Doc = {};
  if (projection._id !== 0 && projection._id !== false && doc._id !== undefined) {
    out._id = clone(doc._id);
  }
  let hasDotted = false;
  for (const [k, v] of entries) {
    if (k === "_id") continue;
    const sliceSpec = getSliceSpec(v);
    if (v !== 1 && v !== true && sliceSpec === null) continue;
    if (!k.includes(".")) {
      if (k in doc && doc[k] !== undefined) {
        const val = doc[k];
        out[k] =
          sliceSpec !== null && Array.isArray(val) ? clone(sliceArray(val, sliceSpec)) : clone(val);
      }
    } else {
      hasDotted = true;
      copyProjectedPath(doc, out, safePathParts(k), 0, sliceSpec);
    }
  }
  if (hasDotted) compactProjectedArrays(out);
  return out;
}

class InMemoryCollection {
  private indexDescriptions: Doc[] = [];
  docs: Doc[] = [];
  private idIndex = new Map<string, number | number[]>();
  private nonScalarIdIndices: number[] = [];
  private fieldIndexes = new Map<string, Map<string, number[]>>();
  private idIndexValid = true;
  private indexedDocsRef: Doc[] | null = null;
  private indexedLength = 0;
  private indexedFirstDoc: Doc | undefined = undefined;
  private indexedLastDoc: Doc | undefined = undefined;

  constructor(
    public name: string,
    /** Owning database, for stages that read another collection ($unionWith). */
    private readonly owner?: InMemoryDb
  ) {
    this.indexedDocsRef = this.docs;
  }

  invalidateIdIndex(): void {
    this.idIndexValid = false;
    this.fieldIndexes.clear();
  }

  private syncIndexMarkers(): void {
    this.indexedDocsRef = this.docs;
    this.indexedLength = this.docs.length;
    this.indexedFirstDoc = this.docs[0];
    this.indexedLastDoc = this.docs.length > 0 ? this.docs[this.docs.length - 1] : undefined;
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

  private getOrBuildFieldIndex(field: string): Map<string, number[]> {
    this.ensureIdIndex();
    let map = this.fieldIndexes.get(field);
    if (map) return map;
    map = new Map<string, number[]>();
    for (let i = 0; i < this.docs.length; i++) {
      this.addFieldEntry(map, this.docs[i]![field], i);
    }
    this.fieldIndexes.set(field, map);
    return map;
  }

  private isIndexFresh(): boolean {
    if (!this.idIndexValid) return false;
    if (this.docs !== this.indexedDocsRef || this.docs.length !== this.indexedLength) return false;
    if (this.docs.length > 0) {
      if (this.docs[0] !== this.indexedFirstDoc) return false;
      if (this.docs[this.docs.length - 1] !== this.indexedLastDoc) return false;
    }
    return true;
  }

  private ensureIdIndex(): void {
    if (this.isIndexFresh()) return;
    this.idIndex.clear();
    this.nonScalarIdIndices = [];
    this.fieldIndexes.clear();
    for (let i = 0; i < this.docs.length; i++) {
      this.addDocToIdIndex(this.docs[i]!, i);
    }
    this.idIndexValid = true;
    this.syncIndexMarkers();
  }

  private pushDoc(doc: Doc): void {
    const index = this.docs.length;
    const indexWasFresh = this.isIndexFresh();
    this.docs.push(doc);
    if (indexWasFresh) {
      this.addDocToIdIndex(doc, index);
      for (const [field, map] of this.fieldIndexes) {
        this.addFieldEntry(map, doc[field], index);
      }
      this.syncIndexMarkers();
    } else {
      this.idIndexValid = false;
      this.fieldIndexes.clear();
    }
  }

  private snapshotIndexedFields(doc: Doc): Array<[string, unknown]> | null {
    if (this.fieldIndexes.size === 0) return null;
    const snap: Array<[string, unknown]> = [];
    for (const field of this.fieldIndexes.keys()) {
      snap.push([field, doc[field]]);
    }
    return snap;
  }

  private reconcileIndexedFieldsAfterUpdate(doc: Doc, snap: Array<[string, unknown]> | null): void {
    if (!snap) return;
    for (const [field, prevVal] of snap) {
      const nextVal = doc[field];
      if (prevVal === nextVal && !Array.isArray(prevVal) && !isPlainObject(prevVal)) continue;
      if (!Array.isArray(prevVal) && !Array.isArray(nextVal) && sameValue(prevVal, nextVal)) {
        continue;
      }
      this.fieldIndexes.delete(field);
    }
  }

  private hasIdValue(id: unknown): boolean {
    this.ensureIdIndex();
    const keys = Array.isArray(id) ? null : candidateIdKeys(id);
    if (keys !== null) {
      for (const key of keys) {
        if (this.idIndex.has(key)) return true;
      }
      for (const idx of this.nonScalarIdIndices) {
        if (sameValue(this.docs[idx]?._id, id)) return true;
      }
      return false;
    }
    return this.docs.some((d) => sameValue(d._id, id));
  }

  private lookupIndicesByIdScalar(id: unknown): number[] {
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
      if (sameValue(this.docs[idx]?._id, id)) seen.add(idx);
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

  private candidateIndicesForFilter(filter: Doc): number[] | null {
    if (Object.prototype.hasOwnProperty.call(filter, "_id")) {
      const cond = filter._id;
      let targetValues: unknown[] | null = null;
      if (!isPlainObject(cond)) {
        if (!Array.isArray(cond) && candidateIdKeys(cond) !== null) targetValues = [cond];
      } else {
        const condKeys = Object.keys(cond);
        if (condKeys.length === 1 && condKeys[0] === "$eq") {
          const eqVal = cond.$eq;
          if (!Array.isArray(eqVal) && candidateIdKeys(eqVal) !== null) targetValues = [eqVal];
        } else if (condKeys.length === 1 && condKeys[0] === "$in" && Array.isArray(cond.$in)) {
          const list = cond.$in as unknown[];
          if (list.every((item) => !Array.isArray(item) && candidateIdKeys(item) !== null)) {
            targetValues = list;
          }
        }
      }
      if (targetValues !== null) {
        this.ensureIdIndex();
        if (targetValues.length === 0) return [];
        if (targetValues.length === 1) {
          const hits = this.lookupIndicesByIdScalar(targetValues[0]);
          if (hits.length > 1) hits.sort((a, b) => a - b);
          return hits;
        }
        const seen = new Set<number>();
        for (const value of targetValues) {
          for (const idx of this.lookupIndicesByIdScalar(value)) {
            seen.add(idx);
          }
        }
        return [...seen].sort((a, b) => a - b);
      }
    }

    if (this.docs.length < 24) return null;

    const fieldCandidates: Array<{ field: string; targets: unknown[] }> = [];
    for (const [key, cond] of Object.entries(filter)) {
      if (key === "_id" || key.startsWith("$") || key.includes(".")) continue;
      const targets = this.extractScalarTargets(cond);
      if (targets !== null) fieldCandidates.push({ field: key, targets });
    }
    if (fieldCandidates.length === 0) return null;

    this.ensureIdIndex();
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
        const map = this.getOrBuildFieldIndex(entry.field);
        lists.push(this.lookupFieldIndices(map, entry.targets));
      }
    } else if (lists.length === 1 && lists[0]!.length > 16 && fieldCandidates.length > 1) {
      for (const entry of fieldCandidates) {
        if (this.fieldIndexes.has(entry.field)) continue;
        if (entry.targets.every((v) => typeof v === "boolean" || v === null)) continue;
        const map = this.getOrBuildFieldIndex(entry.field);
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

  /** Reference resets remove both documents and secondary indexes. */
  async drop(): Promise<boolean> {
    this.docs = [];
    this.idIndex.clear();
    this.nonScalarIdIndices = [];
    this.fieldIndexes.clear();
    this.idIndexValid = true;
    this.syncIndexMarkers();
    this.indexDescriptions = [];
    return true;
  }

  async findOne(filter: Doc = {}, options?: { projection?: Doc }): Promise<Doc | null> {
    return withQueryCache(() => {
      const candidates = this.candidateIndicesForFilter(filter);
      if (candidates !== null) {
        for (const idx of candidates) {
          const doc = this.docs[idx]!;
          if (matchesFilter(doc, filter)) return materializeRow(doc, options?.projection);
        }
        return null;
      }
      const found = this.docs.find((d) => matchesFilter(d, filter));
      return found ? materializeRow(found, options?.projection) : null;
    });
  }

  find(filter: Doc = {}, options?: { projection?: Doc }) {
    let rows = withQueryCache(() => {
      const candidates = this.candidateIndicesForFilter(filter);
      if (candidates !== null) {
        const matched: Doc[] = [];
        for (const idx of candidates) {
          const doc = this.docs[idx]!;
          if (matchesFilter(doc, filter)) matched.push(doc);
        }
        return matched;
      }
      return this.docs.filter((d) => matchesFilter(d, filter));
    });
    let activeProjection = options?.projection;
    const cursor = {
      project: (spec?: Doc) => {
        activeProjection = spec;
        return cursor;
      },
      sort: (spec: Record<string, number>) => {
        rows.sort((a, b) => {
          for (const [field, direction] of Object.entries(spec)) {
            const comparable = (value: unknown): number | string | null | undefined =>
              value instanceof Date
                ? value.getTime()
                : value instanceof ObjectId
                  ? value.toHexString()
                  : (value as number | string | null | undefined);
            const av = comparable(getPath(a, field));
            const bv = comparable(getPath(b, field));
            if (av === bv || (av == null && bv == null)) continue;
            const order = direction < 0 ? -1 : 1;
            if (av == null) return -order;
            if (bv == null) return order;
            return (av < bv ? -1 : 1) * order;
          }
          return 0;
        });
        return cursor;
      },
      limit: (n: number) => {
        rows = rows.slice(0, n);
        return cursor;
      },
      skip: (n: number) => {
        rows = rows.slice(n);
        return cursor;
      },
      batchSize: () => cursor,
      next: async () => {
        const nextRow = rows.shift();
        return nextRow ? materializeRow(nextRow, activeProjection) : null;
      },
      toArray: async () => rows.map((row) => materializeRow(row, activeProjection)),
      // Driver cursors are async-iterable, and seed code streams large
      // collections with `for await (const doc of col.find(...))` rather than
      // materialising them. Read `rows` lazily so a `.limit()` chained after
      // this still applies.
      async *[Symbol.asyncIterator]() {
        for (const row of rows) yield materializeRow(row, activeProjection);
      },
    };
    return cursor;
  }

  async insertOne(doc: Doc): Promise<{ insertedId: unknown }> {
    const id = doc._id ?? new ObjectId();
    if (this.hasIdValue(id)) {
      const err = new Error("E11000 duplicate key error") as Error & { code: number };
      err.code = 11000;
      throw err;
    }
    this.pushDoc(clone({ ...doc, _id: id }));
    return { insertedId: id };
  }

  async insertMany(docs: Doc[]): Promise<{
    insertedCount: number;
    insertedIds: Record<number, unknown>;
  }> {
    const insertedIds: Record<number, unknown> = {};
    for (const [index, doc] of docs.entries()) {
      insertedIds[index] = (await this.insertOne(doc)).insertedId;
    }
    return { insertedCount: docs.length, insertedIds };
  }

  async updateOne(
    filter: Doc,
    update: Update,
    options: { upsert?: boolean } = {}
  ): Promise<{
    matchedCount: number;
    modifiedCount: number;
    upsertedCount: number;
    upsertedId?: unknown;
  }> {
    return withQueryCache(() => {
      let target: Doc | undefined;
      const candidates = this.candidateIndicesForFilter(filter);
      if (candidates !== null) {
        for (const idx of candidates) {
          const doc = this.docs[idx]!;
          if (matchesFilter(doc, filter)) {
            target = doc;
            break;
          }
        }
      } else {
        target = this.docs.find((d) => matchesFilter(d, filter));
      }
      if (!target) {
        if (options.upsert) {
          const seed = seedFromFilter(filter);
          applyUpdate(
            seed,
            Array.isArray(update)
              ? update
              : {
                  ...update,
                  ...((update.$setOnInsert as Doc)
                    ? { $set: { ...(update.$set as Doc), ...(update.$setOnInsert as Doc) } }
                    : {}),
                }
          );
          this.pushDoc(seed);
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: seed._id };
        }
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      }
      const prevId = target._id;
      const snap = this.snapshotIndexedFields(target);
      applyUpdate(target, resolvePositional(target, update, filter));
      if (!sameValue(prevId, target._id)) this.invalidateIdIndex();
      else this.reconcileIndexedFieldsAfterUpdate(target, snap);
      return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
    });
  }

  async updateMany(
    filter: Doc,
    update: Update
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    return withQueryCache(() => {
      const candidates = this.candidateIndicesForFilter(filter);
      const targets =
        candidates !== null
          ? candidates.map((idx) => this.docs[idx]!).filter((d) => matchesFilter(d, filter))
          : this.docs.filter((d) => matchesFilter(d, filter));
      for (const doc of targets) {
        const prevId = doc._id;
        const snap = this.snapshotIndexedFields(doc);
        applyUpdate(doc, resolvePositional(doc, update, filter));
        if (!sameValue(prevId, doc._id)) this.invalidateIdIndex();
        else this.reconcileIndexedFieldsAfterUpdate(doc, snap);
      }
      return { matchedCount: targets.length, modifiedCount: targets.length };
    });
  }

  async findOneAndUpdate(
    filter: Doc,
    update: Update,
    options: { returnDocument?: "before" | "after"; upsert?: boolean } = {}
  ): Promise<Doc | null> {
    return withQueryCache(() => {
      let target: Doc | undefined;
      const candidates = this.candidateIndicesForFilter(filter);
      if (candidates !== null) {
        for (const idx of candidates) {
          const doc = this.docs[idx]!;
          if (matchesFilter(doc, filter)) {
            target = doc;
            break;
          }
        }
      } else {
        target = this.docs.find((d) => matchesFilter(d, filter));
      }
      if (!target) {
        // Without upsert this is the ONLY path `getNextSequentialId` can take on a
        // fresh world — it calls with `{ upsert: true }` against an empty
        // `counters` collection, gets null back, and throws. That made a real
        // `bootstrapGameWorld` impossible to run here.
        if (!options.upsert) return null;
        const seed = seedFromFilter(filter);
        applyUpdate(
          seed,
          Array.isArray(update)
            ? update
            : {
                ...update,
                ...((update.$setOnInsert as Doc)
                  ? { $set: { ...(update.$set as Doc), ...(update.$setOnInsert as Doc) } }
                  : {}),
              }
        );
        this.pushDoc(seed);
        // Mongo returns null for `before` on an upsert: there was no prior doc.
        return options.returnDocument === "before" ? null : clone(seed);
      }
      const before = clone(target);
      const prevId = target._id;
      const snap = this.snapshotIndexedFields(target);
      applyUpdate(target, resolvePositional(target, update, filter));
      if (!sameValue(prevId, target._id)) this.invalidateIdIndex();
      else this.reconcileIndexedFieldsAfterUpdate(target, snap);
      return options.returnDocument === "before" ? before : clone(target);
    });
  }

  async replaceOne(
    filter: Doc,
    replacement: Doc,
    options: { upsert?: boolean } = {}
  ): Promise<{
    matchedCount: number;
    modifiedCount: number;
    upsertedCount: number;
    upsertedId?: unknown;
  }> {
    return withQueryCache(() => {
      let index = -1;
      const candidates = this.candidateIndicesForFilter(filter);
      if (candidates !== null) {
        for (const idx of candidates) {
          if (matchesFilter(this.docs[idx]!, filter)) {
            index = idx;
            break;
          }
        }
      } else {
        index = this.docs.findIndex((d) => matchesFilter(d, filter));
      }
      if (index < 0) {
        if (!options.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
        const inserted = { ...seedFromFilter(filter), ...clone(replacement) };
        this.pushDoc(inserted);
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: inserted._id };
      }
      // A replace keeps `_id` and discards every other previous field — unlike
      // `$set`, which merges.
      const existing = this.docs[index]!;
      const id = existing._id;
      const snap = this.snapshotIndexedFields(existing);
      const replaced = { ...clone(replacement), _id: id };
      const indexWasFresh = this.isIndexFresh();
      this.docs[index] = replaced;
      if (indexWasFresh) {
        this.reconcileIndexedFieldsAfterUpdate(replaced, snap);
        this.syncIndexMarkers();
      } else {
        this.invalidateIdIndex();
      }
      return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
    });
  }

  async distinct(field: string, filter: Doc = {}): Promise<unknown[]> {
    return withQueryCache(() => {
      const seen = new Set<unknown>();
      const candidates = this.candidateIndicesForFilter(filter);
      const source = candidates !== null ? candidates.map((idx) => this.docs[idx]!) : this.docs;
      for (const doc of source) {
        if (!matchesFilter(doc, filter)) continue;
        const value = getPath(doc, field);
        // Mongo flattens array values into the distinct set.
        if (Array.isArray(value)) value.forEach((v) => seen.add(v));
        else if (value !== undefined) seen.add(value);
      }
      return [...seen];
    });
  }

  /** Whatever `createIndex` has recorded; empty until something creates one. */
  async indexes(): Promise<Doc[]> {
    return [...this.indexDescriptions];
  }

  async deleteOne(filter: Doc): Promise<{ deletedCount: number }> {
    return withQueryCache(() => {
      let index = -1;
      const candidates = this.candidateIndicesForFilter(filter);
      if (candidates !== null) {
        for (const idx of candidates) {
          if (matchesFilter(this.docs[idx]!, filter)) {
            index = idx;
            break;
          }
        }
      } else {
        index = this.docs.findIndex((d) => matchesFilter(d, filter));
      }
      if (index < 0) return { deletedCount: 0 };
      this.docs.splice(index, 1);
      this.invalidateIdIndex();
      return { deletedCount: 1 };
    });
  }

  async deleteMany(filter: Doc): Promise<{ deletedCount: number }> {
    return withQueryCache(() => {
      const candidates = this.candidateIndicesForFilter(filter);
      if (candidates !== null) {
        const toDelete = new Set<number>();
        for (const idx of candidates) {
          if (matchesFilter(this.docs[idx]!, filter)) toDelete.add(idx);
        }
        if (toDelete.size === 0) return { deletedCount: 0 };
        this.docs = this.docs.filter((_, idx) => !toDelete.has(idx));
        this.invalidateIdIndex();
        return { deletedCount: toDelete.size };
      }
      const before = this.docs.length;
      this.docs = this.docs.filter((d) => !matchesFilter(d, filter));
      if (this.docs.length !== before) {
        this.invalidateIdIndex();
      }
      return { deletedCount: before - this.docs.length };
    });
  }

  async countDocuments(filter: Doc = {}): Promise<number> {
    return withQueryCache(() => {
      const candidates = this.candidateIndicesForFilter(filter);
      if (candidates !== null) {
        let count = 0;
        for (const idx of candidates) {
          if (matchesFilter(this.docs[idx]!, filter)) count++;
        }
        return count;
      }
      return this.docs.filter((d) => matchesFilter(d, filter)).length;
    });
  }

  async bulkWrite(ops: Doc[]): Promise<{
    insertedCount: number;
    matchedCount: number;
    modifiedCount: number;
    upsertedCount: number;
    deletedCount: number;
    upsertedIds: Record<number, unknown>;
  }> {
    let inserted = 0;
    let deleted = 0;
    let matched = 0;
    let modified = 0;
    let upserted = 0;
    const upsertedIds: Record<number, unknown> = {};
    for (const [index, op] of ops.entries()) {
      if (op.updateOne) {
        const { filter, update, upsert } = op.updateOne as {
          filter: Doc;
          update: Doc;
          upsert?: boolean;
        };
        const res = await this.updateOne(filter, update, { upsert });
        matched += res.matchedCount;
        modified += res.modifiedCount;
        upserted += res.upsertedCount;
        if (res.upsertedCount) upsertedIds[index] = res.upsertedId;
      } else if (op.insertOne) {
        await this.insertOne((op.insertOne as { document: Doc }).document);
        inserted++;
      } else if (op.replaceOne) {
        const { filter, replacement, upsert } = op.replaceOne as {
          filter: Doc;
          replacement: Doc;
          upsert?: boolean;
        };
        const res = await this.replaceOne(filter, replacement, { upsert });
        matched += res.matchedCount;
        modified += res.modifiedCount;
        upserted += res.upsertedCount;
        if (res.upsertedCount) upsertedIds[index] = res.upsertedId;
      } else if (op.updateMany) {
        const { filter, update } = op.updateMany as { filter: Doc; update: Update };
        const res = await this.updateMany(filter, update);
        matched += res.matchedCount;
        modified += res.modifiedCount;
      } else if (op.deleteMany) {
        const { filter } = op.deleteMany as { filter: Doc };
        deleted += (await this.deleteMany(filter)).deletedCount;
      } else if (op.deleteOne) {
        const { filter } = op.deleteOne as { filter: Doc };
        deleted += (await this.deleteOne(filter)).deletedCount;
      } else {
        // Still throws on anything it does not understand. Returning silently
        // would make a seeder that writes nothing look like one that worked.
        throw new Error(`inMemoryDb: unsupported bulk op ${Object.keys(op).join(",")}`);
      }
    }
    return {
      insertedCount: inserted,
      deletedCount: deleted,
      matchedCount: matched,
      modifiedCount: modified,
      upsertedCount: upserted,
      upsertedIds,
    };
  }

  /**
   * The pipeline subset the banking passes use: `$match`, `$group` with
   * `$sum` / `$min` / `$max` / `$avg` / `$first` / `$last` over a field or a
   * constant, `$project` with 1/0 and `"$field"` aliases, `$sort`, `$limit`,
   * `$count`, `$unionWith`. Anything else throws, so a test never passes on a stage the
   * adapter quietly ignored.
   */
  aggregate(pipeline: Doc[] = []) {
    return {
      toArray: async () => this.runPipeline(pipeline),
      next: async () => this.runPipeline(pipeline)[0] ?? null,
    };
  }

  /** Synchronous pipeline evaluation shared by `aggregate` and `$unionWith`. */
  runPipeline(pipeline: Doc[] = []): Doc[] {
    return withQueryCache(() => {
      let rows: Doc[] = this.docs.map((d) => ({ ...d }));
      for (const stage of pipeline) {
        const [op] = Object.keys(stage);
        const spec = stage[op] as Doc;
        switch (op) {
          case "$match":
            rows = rows.filter((row) => matchesFilter(row, spec));
            break;
          case "$group": {
            const groups = new Map<string, Doc>();
            for (const row of rows) {
              const idSpec = spec._id;
              const id =
                idSpec === null || idSpec === undefined
                  ? null
                  : typeof idSpec === "string" && idSpec.startsWith("$")
                    ? getPath(row, idSpec.slice(1))
                    : isPlainObject(idSpec) && !Object.keys(idSpec).some((k) => k.startsWith("$"))
                      ? Object.fromEntries(
                          Object.entries(idSpec).map(([k, v]) => [k, evalExpr(v, row)])
                        )
                      : isPlainObject(idSpec)
                        ? evalExpr(idSpec, row)
                        : idSpec;
              const key = JSON.stringify(id === undefined ? null : id);
              let group = groups.get(key);
              if (!group) {
                group = { _id: id ?? null };
                for (const [field, acc] of Object.entries(spec)) {
                  if (field === "_id") continue;
                  const [accOp] = Object.keys(acc as Doc);
                  group[field] =
                    accOp === "$sum" ? 0 : accOp === "$avg" ? { sum: 0, n: 0 } : undefined;
                }
                groups.set(key, group);
              }
              for (const [field, acc] of Object.entries(spec)) {
                if (field === "_id") continue;
                const [accOp] = Object.keys(acc as Doc);
                const operand = (acc as Doc)[accOp];
                const value =
                  typeof operand === "string" && operand.startsWith("$")
                    ? getPath(row, operand.slice(1))
                    : isPlainObject(operand)
                      ? evalExpr(operand, row)
                      : operand;
                const n = typeof value === "number" && Number.isFinite(value) ? value : 0;
                switch (accOp) {
                  case "$sum":
                    group[field] = (group[field] as number) + n;
                    break;
                  case "$min":
                    group[field] =
                      group[field] === undefined ? value : Math.min(group[field] as number, n);
                    break;
                  case "$max":
                    group[field] =
                      group[field] === undefined ? value : Math.max(group[field] as number, n);
                    break;
                  case "$avg": {
                    const state = group[field] as { sum: number; n: number };
                    state.sum += n;
                    state.n += 1;
                    break;
                  }
                  case "$first":
                    if (group[field] === undefined) group[field] = value;
                    break;
                  case "$last":
                    group[field] = value;
                    break;
                  default:
                    throw new Error(`inMemoryDb: $group accumulator ${accOp} is not implemented`);
                }
              }
            }
            rows = [...groups.values()].map((group) => {
              const out: Doc = {};
              for (const [field, value] of Object.entries(group)) {
                const acc = spec[field] as Doc | undefined;
                out[field] =
                  acc && Object.keys(acc)[0] === "$avg"
                    ? (value as { n: number }).n > 0
                      ? (value as { sum: number; n: number }).sum / (value as { n: number }).n
                      : null
                    : value;
              }
              return out;
            });
            break;
          }
          case "$unwind": {
            // String form only: one row per array element, rows without an
            // array (or with an empty one) dropped, as the server does.
            const unwindSpec = stage[op] as unknown;
            if (typeof unwindSpec !== "string" || !unwindSpec.startsWith("$")) {
              throw new Error("inMemoryDb: only the string form of $unwind is supported");
            }
            const path = unwindSpec.slice(1);
            rows = rows.flatMap((row) => {
              const value = getPath(row, path);
              if (!Array.isArray(value)) return [];
              return value.map((element) => {
                const copy = clone(row);
                setPath(copy, path, element);
                return copy;
              });
            });
            break;
          }
          case "$project":
            rows = rows.map((row) => {
              const out: Doc = {};
              const includes = Object.values(spec).some((v) => v === 1 || v === true);
              if (!includes) {
                Object.assign(out, row);
                for (const [field, v] of Object.entries(spec))
                  if (v === 0 || v === false) delete out[field];
                return out;
              }
              if (spec._id !== 0 && spec._id !== false) out._id = row._id;
              for (const [field, v] of Object.entries(spec)) {
                if (v === 1 || v === true) out[field] = getPath(row, field);
                else if (typeof v === "string" && v.startsWith("$"))
                  out[field] = getPath(row, v.slice(1));
              }
              return out;
            });
            break;
          case "$sort": {
            const entries = Object.entries(spec) as Array<[string, number]>;
            rows = [...rows].sort((a, b) => {
              for (const [field, dir] of entries) {
                // ObjectIds compare by value, so equal ids fall through to the next key.
                const sortable = (value: unknown) =>
                  value instanceof ObjectId ? value.toHexString() : value;
                const av = sortable(getPath(a, field)) as number | string;
                const bv = sortable(getPath(b, field)) as number | string;
                if (av === bv) continue;
                if (av === undefined) return 1;
                if (bv === undefined) return -1;
                return (av < bv ? -1 : 1) * (dir < 0 ? -1 : 1);
              }
              return 0;
            });
            break;
          }
          case "$limit":
            rows = rows.slice(0, spec as unknown as number);
            break;
          case "$count":
            rows = [{ [spec as unknown as string]: rows.length }];
            break;
          case "$unionWith": {
            // Both forms: a bare collection name, or { coll, pipeline }.
            const collName = typeof spec === "string" ? spec : (spec.coll as string);
            const subPipeline = typeof spec === "string" ? [] : ((spec.pipeline as Doc[]) ?? []);
            if (!this.owner) {
              throw new Error(
                "inMemoryDb: $unionWith needs a collection created through InMemoryDb"
              );
            }
            rows = rows.concat(this.owner.collection(collName).runPipeline(subPipeline));
            break;
          }
          default:
            throw new Error(`inMemoryDb: aggregate stage ${op} is not implemented`);
        }
      }
      return rows;
    });
  }

  /**
   * Record the index so `indexes()` and `listIndexes()` can report it back.
   *
   * ⚠ IT USED TO RETURN A STRING AND KEEP NOTHING. That was fine while every
   * caller only created indexes. `ensureProviderIdentityIndexes` both creates
   * one AND reads it back to confirm it exists, so a stub that forgets makes
   * the verification throw "Required provider identity index ... is
   * unavailable" -- a failure that looks like a broken index and is really a
   * gap in the double.
   */
  async createIndex(key: Doc = {}, options: Doc = {}): Promise<string> {
    const name =
      typeof options.name === "string"
        ? options.name
        : Object.keys(key)
            .map((field) => `${field}_${key[field] as string}`)
            .join("_") || "index";
    this.indexDescriptions = this.indexDescriptions.filter((index) => index.name !== name);
    this.indexDescriptions.push({ ...options, name, key });
    return name;
  }

  /** Mongo returns a cursor here, not an array. */
  listIndexes(): { toArray: () => Promise<Doc[]> } {
    return { toArray: async () => [...this.indexDescriptions] };
  }

  /**
   * Drop a recorded index by name.
   *
   * Real Mongo throws when the index is absent, and the seeders rely on that:
   * `indexes/helpers.ts` drops an existing index only after finding it in
   * `listIndexes()`, and the migrations guard on a name they just read. A stub
   * that silently succeeded would hide a seeder dropping something it never
   * checked for.
   */
  async dropIndex(name: string): Promise<void> {
    const before = this.indexDescriptions.length;
    this.indexDescriptions = this.indexDescriptions.filter((index) => index.name !== name);
    if (this.indexDescriptions.length === before) {
      throw new MongoServerError({
        message: `index not found with name [${name}]`,
        code: 27,
        codeName: "IndexNotFound",
      });
    }
  }
}

export class InMemoryDb {
  collections = new Map<string, InMemoryCollection>();

  collection(name: string): InMemoryCollection {
    let existing = this.collections.get(name);
    if (!existing) {
      existing = new InMemoryCollection(name, this);
      this.collections.set(name, existing);
    }
    return existing;
  }

  /** Seed documents into a collection. Returns the collection for chaining. */
  seed(name: string, docs: Doc[]): InMemoryCollection {
    const col = this.collection(name);
    for (const doc of docs) col.docs.push(clone(doc));
    return col;
  }
}

export function createInMemoryDb(): InMemoryDb {
  return new InMemoryDb();
}
