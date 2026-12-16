import { ObjectId } from "mongodb";

type RevivedObjectIds<T> = T extends ObjectId | Date
  ? T
  : T extends object
    ? keyof T extends "$oid"
      ? T extends { $oid: string }
        ? ObjectId
        : T
      : { [K in keyof T]: RevivedObjectIds<T[K]> }
    : T;

/** `{ $oid: hex }` markers become driver ObjectIds; everything else is copied. */
export function reviveObjectIds<T>(value: T): RevivedObjectIds<T>;
export function reviveObjectIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry: unknown) => reviveObjectIds(entry));
  if (value && typeof value === "object") {
    if (value instanceof ObjectId || value instanceof Date) return value;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1 && keys[0] === "$oid" && typeof record.$oid === "string") {
      return new ObjectId(record.$oid);
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(record)) out[key] = reviveObjectIds(inner);
    return out;
  }
  return value;
}
