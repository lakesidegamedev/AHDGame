import { NextResponse } from "next/server";
import { ObjectId, type Document } from "mongodb";
import { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { requireWorldAccessToken } from "@/lib/api/requireWorldAccessToken";
import { authConfig } from "@/lib/config/auth";
import { getDb } from "@/lib/mongodb";
import { adminLogsCollection } from "@/lib/db/repositories/adminLogs";

const BLOCKED_KEYS = new Set(["$where", "$function", "$accumulator"]);
const PROTECTED_USER_FIELDS = new Set([
  "password",
  "passwordHash",
  "tokens",
  "accessToken",
  "refreshToken",
  "discordToken",
  "sessionToken",
  "isAdmin",
  "role",
]);
const UPDATE_OPERATOR_FIELDS = [
  "$set",
  "$unset",
  "$setOnInsert",
  "$inc",
  "$mul",
  "$min",
  "$max",
  "$rename",
  "$push",
  "$pull",
  "$addToSet",
  "$pop",
];

const mutateSchema = z.object({
  collection: z.string().min(1).max(100),
  action: z.enum(["updateOne", "updateMany", "insertOne", "deleteOne", "deleteMany"]),
  filter: z.record(z.string(), z.unknown()).optional(),
  update: z.record(z.string(), z.unknown()).optional(),
  document: z.record(z.string(), z.unknown()).optional(),
  upsert: z.boolean().optional(),
  actor: z.string().min(1).max(100).optional(),
  reason: z.string().max(300).optional(),
});

function isValidCollectionName(name: string): boolean {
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

function findBlockedKey(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findBlockedKey(item);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (BLOCKED_KEYS.has(key)) return key;
      const hit = findBlockedKey(nested);
      if (hit) return hit;
    }
  }
  return null;
}

function findProtectedUserField(target: Record<string, unknown>, isUpdate: boolean): string | null {
  const checkObjectKeys = (obj: Record<string, unknown>): string | null => {
    for (const key of Object.keys(obj)) {
      const root = key.split(".")[0];
      if (PROTECTED_USER_FIELDS.has(root)) return key;
    }
    return null;
  };
  if (!isUpdate) {
    return checkObjectKeys(target);
  }
  for (const op of UPDATE_OPERATOR_FIELDS) {
    const nested = target[op];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const hit = checkObjectKeys(nested as Record<string, unknown>);
      if (hit) return hit;
      if (op === "$rename") {
        for (const val of Object.values(nested as Record<string, unknown>)) {
          if (typeof val === "string") {
            const destRoot = val.split(".")[0];
            if (PROTECTED_USER_FIELDS.has(destRoot)) return val;
          }
        }
      }
    }
  }
  return checkObjectKeys(target);
}

function hydrateValue(value: unknown, key?: string): unknown {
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

export async function POST(request: Request) {
  try {
    if (!authConfig.worldAccessGateEnabled()) {
      return errorResponse(404, "Not found");
    }
    const auth = await requireWorldAccessToken(request);
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, mutateSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { collection, action, upsert, reason } = parsed.data;
    const actor = parsed.data.actor ?? "internal:api";
    if (!isValidCollectionName(collection)) {
      return errorResponse(400, "Invalid collection name");
    }

    const filterInput = parsed.data.filter ?? {};
    const updateInput = parsed.data.update;
    const documentInput = parsed.data.document;

    for (const candidate of [filterInput, updateInput, documentInput]) {
      if (!candidate) continue;
      const blocked = findBlockedKey(candidate);
      if (blocked) return errorResponse(400, `Operator ${blocked} is not permitted`);
    }

    if (
      (action === "updateMany" || action === "deleteMany") &&
      Object.keys(filterInput).length === 0
    ) {
      return errorResponse(400, `${action} requires a non-empty filter`);
    }

    if (collection === "users") {
      if ((action === "updateOne" || action === "updateMany") && updateInput) {
        const hit = findProtectedUserField(updateInput, true);
        if (hit) return errorResponse(403, `Modifying protected users field ${hit} is blocked`);
      }
      if (action === "insertOne" && documentInput) {
        const hit = findProtectedUserField(documentInput, false);
        if (hit) return errorResponse(403, `Writing protected users field ${hit} is blocked`);
      }
    }

    const db = await getDb();
    const col = db.collection<Document>(collection);
    let result: Record<string, unknown>;
    let summary: string;

    if (action === "insertOne") {
      if (!documentInput) return errorResponse(400, "document is required for insertOne");
      const doc = hydrateValue(documentInput) as Document;
      const inserted = await col.insertOne(doc);
      result = { acknowledged: inserted.acknowledged, insertedId: inserted.insertedId };
      summary = `insertOne on ${collection}`;
    } else if (action === "updateOne") {
      if (!updateInput) return errorResponse(400, "update is required for updateOne");
      const filter = hydrateValue(filterInput) as Document;
      const update = hydrateValue(updateInput) as Document;
      const updated = await col.updateOne(filter, update, { upsert: upsert === true });
      result = {
        acknowledged: updated.acknowledged,
        matchedCount: updated.matchedCount,
        modifiedCount: updated.modifiedCount,
        upsertedId: updated.upsertedId ?? null,
      };
      summary = `updateOne on ${collection} (matched=${updated.matchedCount}, modified=${updated.modifiedCount})`;
    } else if (action === "updateMany") {
      if (!updateInput) return errorResponse(400, "update is required for updateMany");
      const filter = hydrateValue(filterInput) as Document;
      const update = hydrateValue(updateInput) as Document;
      const updated = await col.updateMany(filter, update);
      result = {
        acknowledged: updated.acknowledged,
        matchedCount: updated.matchedCount,
        modifiedCount: updated.modifiedCount,
      };
      summary = `updateMany on ${collection} (matched=${updated.matchedCount}, modified=${updated.modifiedCount})`;
    } else if (action === "deleteOne") {
      const filter = hydrateValue(filterInput) as Document;
      const deleted = await col.deleteOne(filter);
      result = { acknowledged: deleted.acknowledged, deletedCount: deleted.deletedCount };
      summary = `deleteOne on ${collection} (deleted=${deleted.deletedCount})`;
    } else {
      const filter = hydrateValue(filterInput) as Document;
      const deleted = await col.deleteMany(filter);
      result = { acknowledged: deleted.acknowledged, deletedCount: deleted.deletedCount };
      summary = `deleteMany on ${collection} (deleted=${deleted.deletedCount})`;
    }

    await adminLogsCollection<Document>(db).insertOne({
      category: "system",
      action: "world_db_mutate",
      username: actor,
      adminUsername: actor,
      actor,
      collection,
      mutationAction: action,
      summary: reason ? `${summary}: ${reason}` : summary,
      details: reason ? `${summary}: ${reason}` : summary,
      createdAt: new Date(),
    });

    return NextResponse.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}
