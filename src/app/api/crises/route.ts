/**
 * Public crisis listing for the player-facing crisis page.
 * GET /api/crises?scope=global|country|region&status=active|resolved|all
 * Auth: none required
 */
import { NextResponse } from "next/server";
import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError } from "@/lib/api/errors";
import { listCrises, type CrisisListResult } from "@/lib/crises/queries/crisisQueries";

const CRISES_CACHE_TTL_MS = 15_000;
const MAX_CRISES_CACHE_ENTRIES = 20;
const CRISES_CACHE_CONTROL = "public, s-maxage=15, stale-while-revalidate=30, no-transform";

type CacheBucket = Map<string, { value: CrisisListResult; expiresAt: number }>;
const crisesCache = new WeakMap<Db, CacheBucket>();

export function clearCrisesCache(db?: Db): void {
  if (db) crisesCache.delete(db);
}

function normalizedCrisisKey(scope: string | null, status: string | null): string {
  const scopeKey = scope && ["global", "country", "region"].includes(scope) ? scope : "any";
  const statusKey = status === "all" ? "all" : status === "resolved" ? "resolved" : "active";
  return `${scopeKey}:${statusKey}`;
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const scope = searchParams.get("scope");
    const status = searchParams.get("status");
    const db = await getDb();

    const key = normalizedCrisisKey(scope, status);
    const now = Date.now();
    let bucket = crisesCache.get(db);
    const cached = bucket?.get(key);
    if (cached && cached.expiresAt > now) {
      return NextResponse.json(cached.value, {
        headers: { "Cache-Control": CRISES_CACHE_CONTROL },
      });
    }

    const result = await listCrises(db, scope, status);
    if (!bucket) {
      bucket = new Map();
      crisesCache.set(db, bucket);
    }
    if (bucket.size >= MAX_CRISES_CACHE_ENTRIES && !bucket.has(key)) {
      const oldestKey = bucket.keys().next().value;
      if (oldestKey !== undefined) bucket.delete(oldestKey);
    }
    bucket.set(key, { value: result, expiresAt: now + CRISES_CACHE_TTL_MS });

    return NextResponse.json(result, {
      headers: { "Cache-Control": CRISES_CACHE_CONTROL },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
