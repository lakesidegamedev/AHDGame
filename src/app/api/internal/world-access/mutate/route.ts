import { NextResponse } from "next/server";
import { type Document } from "mongodb";
import { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { requireWorldAccessToken } from "@/lib/api/requireWorldAccessToken";
import { authConfig } from "@/lib/config/auth";
import { getDb } from "@/lib/mongodb";
import { adminLogsCollection } from "@/lib/db/repositories/adminLogs";
import { findBlockedKey, hydrateValue, isValidCollectionName } from "../mongoHelpers";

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

    if (action === "updateOne" || action === "updateMany") {
      for (const [op, fields] of Object.entries(updateInput ?? {})) {
        if (op === "$setOnInsert" || !fields || typeof fields !== "object") continue;
        if (Object.hasOwn(fields, "_id")) {
          return errorResponse(400, "A record's _id cannot be changed");
        }
      }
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
