// Read-only database inspection.
//
// Half the reason people open mongosh against prod is not to change anything —
// it is to look. If looking requires a shell, the shell is already open when
// the urge to fix something arrives, and the next command is an unlogged
// updateMany. Giving the ledger a first-class read tool closes that door.
//
// Strictly read-only: find, count and distinct. No aggregation pipelines
// (`$merge` and `$out` write), no `$where`, no eval.

import { createHash } from "crypto";
import { ObjectId, type Db, type Filter, type Document, type Sort } from "mongodb";

const WEBHOOK_URL_PREFIXES = [
  "https://discord.com/api/webhooks/",
  "http://discord.com/api/webhooks/",
  "https://discordapp.com/api/webhooks/",
  "http://discordapp.com/api/webhooks/",
  "https://ptb.discord.com/api/webhooks/",
  "https://canary.discord.com/api/webhooks/",
  "https://hooks.slack.com/services/",
];

const SECRET_TOKEN_KEYS = new Set([
  "token",
  "bottoken",
  "bot_token",
  "authtoken",
  "auth_token",
  "accesstoken",
  "access_token",
  "refreshtoken",
  "refresh_token",
  "apitoken",
  "api_token",
  "discordtoken",
  "discord_token",
  "bearertoken",
  "bearer_token",
  "oauthtoken",
  "oauth_token",
  "sessiontoken",
  "session_token",
  "authorization",
]);

const URL_TERMINATORS = new Set([
  " ",
  "\t",
  "\n",
  "\r",
  '"',
  "'",
  ")",
  "}",
  "]",
  ",",
  ";",
  "<",
  ">",
]);

/** Deterministic placeholder so plan hashing stays reproducible across plan/apply without printing secrets. */
export function redactSecretString(value: string): string {
  const digest = createHash("sha256").update(value).digest("hex").slice(0, 8);
  return `[REDACTED sha256:${digest}]`;
}

function segmentMatchesSecretKey(segment: string): boolean {
  const lower = segment.trim().toLowerCase();
  if (!lower) return false;
  if (lower.endsWith("ownerservice")) return false;
  if (
    lower.includes("webhook") ||
    lower.includes("secret") ||
    lower.includes("password") ||
    lower.includes("passwd") ||
    lower.includes("apikey") ||
    lower.includes("api_key") ||
    lower.includes("privatekey") ||
    lower.includes("private_key") ||
    lower.includes("signingkey") ||
    lower.includes("signing_key") ||
    lower.includes("authkey") ||
    lower.includes("auth_key")
  ) {
    return true;
  }
  return SECRET_TOKEN_KEYS.has(lower);
}

/** True when a dot-delimited field path or property key refers to a secret credential or webhook URL. */
export function isSecretKeyPath(keyPath: string): boolean {
  return keyPath.split(".").some(segmentMatchesSecretKey);
}

function redactEmbeddedUrls(text: string): string {
  let out = text;
  for (const prefix of WEBHOOK_URL_PREFIXES) {
    let cursor = 0;
    while (cursor < out.length) {
      const idx = out.toLowerCase().indexOf(prefix, cursor);
      if (idx === -1) break;
      let end = idx + prefix.length;
      while (end < out.length && !URL_TERMINATORS.has(out[end])) {
        end += 1;
      }
      const rawUrl = out.slice(idx, end);
      const placeholder = redactSecretString(rawUrl);
      out = out.slice(0, idx) + placeholder + out.slice(end);
      cursor = idx + placeholder.length;
    }
  }
  return out;
}

function redactStringValue(value: string, forceSecret: boolean): string {
  if (forceSecret) return redactSecretString(value);
  const trimmed = value.trim().toLowerCase();
  if (
    trimmed.startsWith("bearer ") ||
    trimmed.startsWith("bot ") ||
    WEBHOOK_URL_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
  ) {
    return redactSecretString(value);
  }
  return redactEmbeddedUrls(value);
}

/**
 * Recursively return a copy of `value` safe to store or print in remediation
 * plans, detect samples, query outputs, and audit history.
 */
export function redactRemediationValue<T>(value: T, insideSecretField = false): T {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return redactStringValue(value, insideSecretField) as T;
  }
  if (typeof value !== "object") return value;
  if (value instanceof Date || value instanceof ObjectId || Buffer.isBuffer(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactRemediationValue(item, insideSecretField)) as T;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const secretField = insideSecretField || isSecretKeyPath(k);
    out[k] = redactRemediationValue(v, secretField);
  }
  return out as T;
}

/** Redact an array of remediation notes or summary strings without mutating the input array. */
export function redactRemediationNotes(notes: string[]): string[] {
  return notes.map((note) => redactEmbeddedUrls(note));
}

export const MAX_QUERY_LIMIT = 200;

export interface QuerySpec {
  collection: string;
  filter?: Record<string, unknown>;
  projection?: Record<string, 0 | 1>;
  sort?: Record<string, 1 | -1>;
  limit?: number;
}

export interface QueryResult {
  collection: string;
  matched: number;
  returned: number;
  docs: Document[];
  truncated: boolean;
}

/** `$where` and `$function` execute JavaScript server-side. Never accept them. */
function assertNoCodeExecution(filter: Record<string, unknown>): void {
  const serialized = JSON.stringify(filter ?? {});
  for (const banned of ["$where", "$function", "$accumulator", "$expr.$function"]) {
    if (serialized.includes(banned)) {
      throw new Error(`[remediation] "${banned}" is not permitted in a query filter`);
    }
  }
}

/**
 * Filters arrive as JSON, which has no ObjectId or Date. Callers (agents
 * especially) write them in Extended JSON, `{ "$oid": "..." }` and
 * `{ "$date": "..." }`, and Mongo rejects those as unknown operators, or with
 * "cannot nest $ under $in" inside an `$in` list. Revive those two shapes into
 * real values so an id or date lookup works. Anything else passes through.
 */
export function reviveExtendedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviveExtendedJson);
  if (!value || typeof value !== "object" || value instanceof ObjectId || value instanceof Date)
    return value;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (
    keys.length === 1 &&
    keys[0] === "$oid" &&
    typeof obj.$oid === "string" &&
    ObjectId.isValid(obj.$oid)
  )
    return new ObjectId(obj.$oid);
  if (keys.length === 1 && keys[0] === "$date") {
    const raw = obj.$date;
    const date = new Date(
      typeof raw === "object" && raw && "$numberLong" in raw
        ? Number((raw as { $numberLong: string }).$numberLong)
        : (raw as string | number)
    );
    if (!Number.isNaN(date.getTime())) return date;
  }
  return Object.fromEntries(keys.map((k) => [k, reviveExtendedJson(obj[k])]));
}

const readFilter = (filter: Record<string, unknown> | undefined): Filter<Document> => {
  assertNoCodeExecution(filter ?? {});
  return reviveExtendedJson(filter ?? {}) as Filter<Document>;
};

export async function runQuery(db: Db, spec: QuerySpec): Promise<QueryResult> {
  if (!spec.collection) throw new Error("[remediation] query needs a collection");
  const filter = readFilter(spec.filter);

  const limit = Math.min(spec.limit ?? 25, MAX_QUERY_LIMIT);
  const matched = await db.collection(spec.collection).countDocuments(filter);

  let cursor = db.collection(spec.collection).find(filter).limit(limit);
  if (spec.projection) cursor = cursor.project(spec.projection) as typeof cursor;
  if (spec.sort) cursor = cursor.sort(spec.sort as Sort);
  const docs = await cursor.toArray();

  return {
    collection: spec.collection,
    matched,
    returned: docs.length,
    docs: docs.map((doc) => redactRemediationValue(doc)),
    truncated: matched > docs.length,
  };
}

export async function runCount(
  db: Db,
  collection: string,
  filter: Record<string, unknown> = {}
): Promise<number> {
  return db.collection(collection).countDocuments(readFilter(filter));
}

export async function runDistinct(
  db: Db,
  collection: string,
  field: string,
  filter: Record<string, unknown> = {}
): Promise<unknown[]> {
  const values = await db.collection(collection).distinct(field, readFilter(filter));
  return values.slice(0, MAX_QUERY_LIMIT).map((value) => redactRemediationValue(value));
}

/** Collection names plus document counts. The "what is even in here" call. */
const COLLECTION_COUNT_CONCURRENCY = 16;

export async function listCollections(db: Db): Promise<Array<{ name: string; count: number }>> {
  const names = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map((c) => c.name)
    .filter((n) => !n.startsWith("system."))
    .sort();
  // One count per collection, several hundred of them, over a remote link:
  // run them in bounded parallel so the listing stays well under a minute.
  const rows: Array<{ name: string; count: number }> = new Array(names.length);
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const i = next++;
      rows[i] = { name: names[i], count: await db.collection(names[i]).estimatedDocumentCount() };
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(COLLECTION_COUNT_CONCURRENCY, names.length) }, worker)
  );
  return rows;
}
