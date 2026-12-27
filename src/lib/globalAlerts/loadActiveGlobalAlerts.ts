import type { Db } from "mongodb";
import type { GlobalAlert } from "@/lib/db/types/globalAlert";
import { globalAlertsCollection } from "@/lib/db/repositories/globalAlerts";

export interface GlobalAlertClientDto {
  id: string;
  kind: GlobalAlert["kind"];
  countryCode: string;
  insolventCorpCount: number;
  emittedAtTurn: number;
  emittedAtRealtimeMs: number;
  expiresAtRealtimeMs: number;
}

const GLOBAL_ALERTS_CACHE_TTL_MS = 30_000;
const RAW_ALERT_LIMIT = 50;
const CLIENT_ALERT_LIMIT = 10;

const globalAlertsRawCache = new Map<string, { value: GlobalAlert[]; expiresAt: number }>();

function getCacheDbName(db: Db): string | null {
  const name = (db as { databaseName?: unknown }).databaseName;
  return typeof name === "string" && name.length > 0 ? name : null;
}

export function invalidateGlobalAlertsCache(dbName?: string): void {
  if (dbName) {
    globalAlertsRawCache.delete(dbName);
    return;
  }
  globalAlertsRawCache.clear();
}

export function resetGlobalAlertsCacheForTests(): void {
  globalAlertsRawCache.clear();
}

/**
 * Caches raw active non-expired alerts (including `dismissedByUserIds`) per DB.
 * Callers must filter per user and serialize via `filterGlobalAlertsForUser` so
 * one user's dismissals never leak to or hide alerts from another user.
 */
export async function getCachedActiveGlobalAlertsRaw(db: Db): Promise<GlobalAlert[]> {
  const dbName = getCacheDbName(db);
  const nowMs = Date.now();
  if (dbName) {
    const cached = globalAlertsRawCache.get(dbName);
    if (cached && cached.expiresAt > nowMs) {
      return cached.value;
    }
  }

  const alerts = await globalAlertsCollection(db)
    .find({ expiresAtRealtimeMs: { $gt: nowMs } })
    .sort({ emittedAtRealtimeMs: -1 })
    .limit(RAW_ALERT_LIMIT)
    .toArray();

  if (dbName) {
    globalAlertsRawCache.set(dbName, {
      value: alerts,
      expiresAt: nowMs + GLOBAL_ALERTS_CACHE_TTL_MS,
    });
  }
  return alerts;
}

export function filterGlobalAlertsForUser(
  rawAlerts: readonly GlobalAlert[],
  userId: string,
  nowMs = Date.now()
): GlobalAlertClientDto[] {
  const result: GlobalAlertClientDto[] = [];
  for (const alert of rawAlerts) {
    if (alert.expiresAtRealtimeMs <= nowMs) continue;
    const dismissed = alert.dismissedByUserIds?.some((id) => id.toString() === userId) ?? false;
    if (dismissed) continue;
    result.push({
      id: alert._id.toString(),
      kind: alert.kind,
      countryCode: alert.countryCode,
      insolventCorpCount: alert.insolventCorpCount,
      emittedAtTurn: alert.emittedAtTurn,
      emittedAtRealtimeMs: alert.emittedAtRealtimeMs,
      expiresAtRealtimeMs: alert.expiresAtRealtimeMs,
    });
    if (result.length >= CLIENT_ALERT_LIMIT) break;
  }
  return result;
}
