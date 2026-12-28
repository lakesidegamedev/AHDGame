import { ObjectId } from "mongodb";

const BLOCKED_KEYS = new Set(["$where", "$function", "$accumulator"]);
const BLOCKED_PIPELINE_STAGES = new Set(["$out", "$merge"]);

export function isValidCollectionName(name: string): boolean {
  if (!name || name.startsWith("system.") || name.startsWith("$")) return false;
  for (let i = 0; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    if (code === 0 || code === 32) return false;
  }
  return true;
}

function isHex24(value: string): boolean {
  if (value.length !== 24) return false;
  for (let i = 0; i < 24; i += 1) {
    const c = value.charCodeAt(i);
    const isDigit = c >= 48 && c <= 57;
    const isUpper = c >= 65 && c <= 70;
    const isLower = c >= 97 && c <= 102;
    if (!isDigit && !isUpper && !isLower) return false;
  }
  return true;
}

export function findBlockedKey(
  value: unknown,
  blockStages = false,
  isTopStage = false
): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findBlockedKey(item, blockStages, false);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (BLOCKED_KEYS.has(key)) return key;
      if (blockStages && isTopStage && BLOCKED_PIPELINE_STAGES.has(key)) return key;
      const hit = findBlockedKey(nested, blockStages, false);
      if (hit) return hit;
    }
  }
  return null;
}

export function hydrateValue(value: unknown, key?: string): unknown {
  if (typeof value === "string") {
    if (key === "_id" && isHex24(value)) {
      return new ObjectId(value);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => hydrateValue(item));
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (
      keys.length === 1 &&
      keys[0] === "$oid" &&
      typeof obj.$oid === "string" &&
      isHex24(obj.$oid)
    ) {
      return new ObjectId(obj.$oid);
    }
    if (
      keys.length === 1 &&
      keys[0] === "$date" &&
      (typeof obj.$date === "string" || typeof obj.$date === "number")
    ) {
      const dt = new Date(obj.$date);
      if (!Number.isNaN(dt.getTime())) return dt;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = hydrateValue(v, k);
    }
    return out;
  }
  return value;
}
