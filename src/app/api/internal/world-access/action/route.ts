import { NextResponse } from "next/server";
import type { Document } from "mongodb";
import { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { requireWorldAccessToken } from "@/lib/api/requireWorldAccessToken";
import { authConfig } from "@/lib/config/auth";
import { getDb } from "@/lib/mongodb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { countryStateCollection } from "@/lib/db/repositories/countryState";
import { adminLogsCollection } from "@/lib/db/repositories/adminLogs";
import { invalidateGameStateCache } from "@/lib/gameState";
import { startTurnSystem, stopTurnSystem } from "@/lib/turnSystem";

const BLOCKED_KEYS = new Set(["$where", "$function", "$accumulator"]);

const actionSchema = z.object({
  action: z.enum([
    "pause",
    "resume",
    "set_schedule",
    "update_game_config",
    "update_country_state",
    "update_pre_iteration",
  ]),
  nextScheduledTurn: z.string().min(1).max(64).optional(),
  countryId: z.string().min(2).max(12).optional(),
  patch: z.record(z.string(), z.unknown()).optional(),
  actor: z.string().min(1).max(100).optional(),
  reason: z.string().max(300).optional(),
});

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

function hydratePatchDates(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(hydratePatchDates);
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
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
      out[k] = hydratePatchDates(v);
    }
    return out;
  }
  return value;
}

async function logAction(
  db: Awaited<ReturnType<typeof getDb>>,
  input: { actor: string; action: string; summary: string; reason?: string }
) {
  await adminLogsCollection<Document>(db).insertOne({
    category: "system",
    action: `world_action_${input.action}`,
    username: input.actor,
    adminUsername: input.actor,
    actor: input.actor,
    summary: input.reason ? `${input.summary}: ${input.reason}` : input.summary,
    details: input.reason ? `${input.summary}: ${input.reason}` : input.summary,
    createdAt: new Date(),
  });
}

export async function POST(request: Request) {
  try {
    if (!authConfig.worldAccessGateEnabled()) {
      return errorResponse(404, "Not found");
    }
    const auth = await requireWorldAccessToken(request);
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, actionSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { action, nextScheduledTurn, countryId, patch, reason } = parsed.data;
    const actor = parsed.data.actor ?? "internal:api";

    if (patch) {
      const blocked = findBlockedKey(patch);
      if (blocked) return errorResponse(400, `Operator ${blocked} is not permitted`);
    }

    const db = await getDb();

    if (action === "pause") {
      const res = await stopTurnSystem();
      if (!res.success) return errorResponse(500, res.message);
      await logAction(db, { actor, action, summary: res.message, reason });
      return NextResponse.json(
        { ok: true, action, message: res.message },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (action === "resume") {
      const res = await startTurnSystem();
      if (!res.success) return errorResponse(409, res.message);
      await logAction(db, { actor, action, summary: res.message, reason });
      return NextResponse.json(
        { ok: true, action, message: res.message },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (action === "set_schedule") {
      if (!nextScheduledTurn) {
        return errorResponse(400, "nextScheduledTurn ISO timestamp is required");
      }
      const targetDate = new Date(nextScheduledTurn);
      if (Number.isNaN(targetDate.getTime())) {
        return errorResponse(400, "nextScheduledTurn must be a valid ISO timestamp");
      }
      const now = new Date();
      const result = await gameStateCollection<{ _id: string } & Document>(db).updateOne(
        { _id: "current" },
        { $set: { nextScheduledTurn: targetDate, updatedAt: now } }
      );
      invalidateGameStateCache();
      const summary = `Set nextScheduledTurn to ${targetDate.toISOString()}`;
      await logAction(db, { actor, action, summary, reason });
      return NextResponse.json(
        {
          ok: true,
          action,
          matchedCount: result.matchedCount,
          modifiedCount: result.modifiedCount,
          nextScheduledTurn: targetDate.toISOString(),
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (action === "update_game_config") {
      if (!patch || Object.keys(patch).length === 0) {
        return errorResponse(400, "non-empty patch object is required");
      }
      const cleanPatch = hydratePatchDates(patch) as Record<string, unknown>;
      delete cleanPatch._id;
      cleanPatch.updatedAt = new Date();
      const result = await gameConfigCollection<{ _id: string } & Document>(db).updateOne(
        { _id: "default" },
        { $set: cleanPatch },
        { upsert: true }
      );
      const keys = Object.keys(cleanPatch)
        .filter((k) => k !== "updatedAt")
        .join(", ");
      await logAction(db, { actor, action, summary: `Updated gameConfig fields: ${keys}`, reason });
      return NextResponse.json(
        {
          ok: true,
          action,
          matchedCount: result.matchedCount,
          modifiedCount: result.modifiedCount,
          updatedFields: Object.keys(cleanPatch),
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (action === "update_country_state") {
      const normalizedCountry = countryId?.trim().toUpperCase();
      if (!normalizedCountry) {
        return errorResponse(400, "countryId is required");
      }
      if (!patch || Object.keys(patch).length === 0) {
        return errorResponse(400, "non-empty patch object is required");
      }
      const cleanPatch = hydratePatchDates(patch) as Record<string, unknown>;
      delete cleanPatch._id;
      cleanPatch.updatedAt = new Date();
      const result = await countryStateCollection<{ _id: string } & Document>(db).updateOne(
        { _id: normalizedCountry },
        { $set: cleanPatch }
      );
      if (result.matchedCount === 0) {
        return errorResponse(404, `countryState ${normalizedCountry} not found`);
      }
      const keys = Object.keys(cleanPatch)
        .filter((k) => k !== "updatedAt")
        .join(", ");
      await logAction(db, {
        actor,
        action,
        summary: `Updated countryState ${normalizedCountry} fields: ${keys}`,
        reason,
      });
      return NextResponse.json(
        {
          ok: true,
          action,
          countryId: normalizedCountry,
          matchedCount: result.matchedCount,
          modifiedCount: result.modifiedCount,
          updatedFields: Object.keys(cleanPatch),
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (!patch || Object.keys(patch).length === 0) {
      return errorResponse(400, "non-empty patch object is required");
    }
    const cleanPatch = hydratePatchDates(patch) as Record<string, unknown>;
    const setFields: Record<string, unknown> = { updatedAt: new Date() };
    for (const [key, value] of Object.entries(cleanPatch)) {
      if (key.startsWith("$") || key.includes(".")) {
        return errorResponse(400, `Invalid preIteration field name: ${key}`);
      }
      setFields[`preIteration.${key}`] = value;
    }
    const result = await gameStateCollection<{ _id: string } & Document>(db).updateOne(
      { _id: "current" },
      { $set: setFields }
    );
    invalidateGameStateCache();
    const keys = Object.keys(cleanPatch).join(", ");
    await logAction(db, {
      actor,
      action,
      summary: `Updated gameState.preIteration fields: ${keys}`,
      reason,
    });
    return NextResponse.json(
      {
        ok: true,
        action,
        matchedCount: result.matchedCount,
        modifiedCount: result.modifiedCount,
        updatedFields: Object.keys(cleanPatch),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
