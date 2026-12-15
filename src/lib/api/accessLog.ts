import { getDb } from "@/lib/mongodb";
import { clientIpFromRequest } from "@/lib/utils/network";
import { apiAccessLogCollection } from "@/lib/db/repositories/apiAccessLog";

/**
 * One access log row for endpoint usage and abuse detection.
 * Rows expire via the TTL index in `seedApiAccessIndexes`.
 */
export interface ApiAccessLogEntry {
  /** URL pathname, e.g. "/api/public/v1/elections". */
  path: string;
  /** HTTP method. */
  method: string;
  /** Client IP (best-effort, from proxy headers). */
  ip: string;
  /** User-Agent header, if any. */
  userAgent: string | null;
  /** Rate-limit bucket the request was charged to, if known. */
  bucket?: string;
  /** Owning user id, when the request is attributable to an account. */
  userId?: string;
  /** API key id, when authenticated via an API key. */
  keyId?: string;
  /** How the caller authenticated, including synthetic sessions. */
  authType?: string;
  /**
   * The playtest run a synthetic request belongs to.
   *
   * Recorded so a harness run's traffic can be separated from a person's after
   * the fact. Without it, automated activity is only distinguishable while the
   * character still exists.
   */
  syntheticRunId?: string;
  /** Response status, when known at log time. */
  status?: number;
  timestamp: Date;
}

const BATCH_SIZE = 64;
const MAX_PENDING = 512;
const FLUSH_DELAY_MS = 25;

const pending: ApiAccessLogEntry[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let draining: Promise<void> | undefined;

/** Drain queued entries, joining any write already in progress. */
export function flushApiAccessLog(): Promise<void> {
  if (timer !== undefined) {
    clearTimeout(timer);
    timer = undefined;
  }
  draining ??= Promise.resolve().then(async () => {
    try {
      while (pending.length > 0) {
        const batch = pending.splice(0, BATCH_SIZE);
        try {
          const db = await getDb();
          await apiAccessLogCollection<ApiAccessLogEntry>(db).insertMany(batch, { ordered: false });
        } catch {
          // A failed batch may have partially reached Mongo.
        }
      }
    } finally {
      draining = undefined;
    }
  });
  return draining;
}

/** Queue best-effort instrumentation without waiting on the request path. */
export function logApiAccess(
  request: Request,
  fields: Omit<ApiAccessLogEntry, "path" | "method" | "ip" | "userAgent" | "timestamp">
): void {
  if (pending.length >= MAX_PENDING) return;

  let path = "";
  try {
    path = new URL(request.url).pathname;
  } catch {
    path = request.url;
  }
  const entry: ApiAccessLogEntry = {
    path,
    method: request.method,
    ip: clientIpFromRequest(request),
    userAgent: request.headers.get("user-agent"),
    ...fields,
    timestamp: new Date(),
  };

  pending.push(entry);
  if (draining) return;
  if (pending.length >= BATCH_SIZE) {
    void flushApiAccessLog();
  } else if (timer === undefined) {
    timer = setTimeout(() => void flushApiAccessLog(), FLUSH_DELAY_MS);
    timer.unref();
  }
}
