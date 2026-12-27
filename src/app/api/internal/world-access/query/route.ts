import { NextResponse } from "next/server";
import { ObjectId, type Document } from "mongodb";
import { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { requireWorldAccessToken } from "@/lib/api/requireWorldAccessToken";
import { authConfig } from "@/lib/config/auth";
import { getDb } from "@/lib/mongodb";

const BLOCKED_KEYS = new Set(["$where", "$function", "$accumulator"]);
const BLOCKED_PIPELINE_STAGES = new Set(["$out", "$merge"]);
const SENSITIVE_FIELDS = new Set([
  "password",
  "passwordHash",
  "email",
  "tokens",
  "accessToken",
  "refreshToken",
  "discordToken",
  "sessionToken",
]);

const querySchema = z.object({
  collection: z.string().min(1).max(100),
  action: z.enum(["find", "findOne", "count", "aggregate"]),
  filter: z.record(z.string(), z.unknown()).optional(),
  pipeline: z.array(z.record(z.string(), z.unknown())).max(30).optional(),
  projection: z.record(z.string(), z.union([z.number(), z.boolean()])).optional(),
  sort: z.record(z.string(), z.union([z.literal(1), z.literal(-1)])).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  skip: z.number().int().min(0).max(10000).optional(),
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

function findBlockedKey(value: unknown, blockStages: boolean, isTopStage: boolean): string | null {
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

function stripSensitive(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripSensitive);
  }
  if (value instanceof Date || value instanceof ObjectId) {
    return value;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_FIELDS.has(k)) continue;
      out[k] = stripSensitive(v);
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

    const parsed = await parseJsonBody(request, querySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { collection, action, projection, sort, skip } = parsed.data;
    if (!isValidCollectionName(collection)) {
      return errorResponse(400, "Invalid collection name");
    }

    const limit = Math.max(1, Math.min(100, parsed.data.limit ?? 20));
    const filterInput = parsed.data.filter ?? {};
    const blockedFilterKey = findBlockedKey(filterInput, false, false);
    if (blockedFilterKey) {
      return errorResponse(400, `Operator ${blockedFilterKey} is not permitted`);
    }

    const db = await getDb();
    const col = db.collection<Document>(collection);

    if (action === "count") {
      const filter = hydrateValue(filterInput) as Document;
      const count = await col.countDocuments(filter, { maxTimeMS: 10000 });
      return NextResponse.json(
        { ok: true, collection, action, count },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (action === "findOne") {
      const filter = hydrateValue(filterInput) as Document;
      const options: Record<string, unknown> = { maxTimeMS: 10000 };
      if (projection) options.projection = projection;
      if (sort) options.sort = sort;
      const doc = await col.findOne(filter, options);
      return NextResponse.json(
        { ok: true, collection, action, document: doc ? stripSensitive(doc) : null },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (action === "aggregate") {
      const rawPipeline = parsed.data.pipeline ?? [];
      for (const stage of rawPipeline) {
        const blockedStage = findBlockedKey(stage, true, true);
        if (blockedStage) {
          return errorResponse(400, `Operator or stage ${blockedStage} is not permitted`);
        }
      }
      const pipeline = rawPipeline.map((stage) => hydrateValue(stage) as Document);
      const hasLimit = pipeline.some((stage) =>
        Object.prototype.hasOwnProperty.call(stage, "$limit")
      );
      if (!hasLimit) {
        pipeline.push({ $limit: limit });
      }
      const docs = await col
        .aggregate(pipeline, { allowDiskUse: false, maxTimeMS: 10000 })
        .toArray();
      return NextResponse.json(
        {
          ok: true,
          collection,
          action,
          count: docs.length,
          documents: docs.map(stripSensitive),
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const filter = hydrateValue(filterInput) as Document;
    let cursor = col.find(filter, {
      ...(projection ? { projection } : {}),
      maxTimeMS: 10000,
    });
    if (sort) cursor = cursor.sort(sort);
    if (skip) cursor = cursor.skip(skip);
    cursor = cursor.limit(limit);
    const docs = await cursor.toArray();
    return NextResponse.json(
      {
        ok: true,
        collection,
        action,
        count: docs.length,
        documents: docs.map(stripSensitive),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
