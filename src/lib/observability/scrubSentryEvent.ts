import type * as Sentry from "@sentry/nextjs";

const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DOMAIN_CHARS = LETTERS + "0123456789.-";
const EMAIL_LOCAL_CHARS = DOMAIN_CHARS + "_%+";

function stripEmails(text: string): string {
  let start = 0;
  let redacted = "";
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    let left = at;
    while (left > start && EMAIL_LOCAL_CHARS.includes(text[left - 1])) left--;
    if (left === at) continue;

    let right = at + 1;
    while (right < text.length && DOMAIN_CHARS.includes(text[right])) right++;
    while (right > at + 1 && text[right - 1] === ".") right--;
    const domain = text.slice(at + 1, right);
    const dot = domain.indexOf(".");
    if (dot < 1 || domain.length - dot < 3) continue;

    redacted += text.slice(start, left) + "[email]";
    start = right;
  }
  return redacted + text.slice(start);
}

function stripUrlSuffix(raw: string): string {
  const withoutQuery = raw.split("?")[0];
  const end = withoutQuery.indexOf("#");
  return end === -1 ? withoutQuery : withoutQuery.slice(0, end);
}

/** Reduce a URL to its path: no origin-specific query string or fragment. */
function pathOnly(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    return new URL(raw, "https://placeholder.invalid").pathname;
  } catch {
    return stripUrlSuffix(raw);
  }
}

/**
 * Breadcrumb fields that describe what the player did without carrying any
 * payload: request method, path and status, and page-to-page navigation.
 * Everything else in `data` is dropped.
 */
function scrubCrumbData(crumb: Sentry.Breadcrumb): Record<string, unknown> | undefined {
  const data = crumb.data;
  if (!data) return undefined;
  const kept: Record<string, unknown> = {};
  if (crumb.category === "fetch" || crumb.category === "xhr") {
    if (typeof data.method === "string") kept.method = data.method;
    const url = pathOnly(data.url);
    if (url) kept.url = url;
    if (typeof data.status_code === "number") kept.status_code = data.status_code;
  } else if (crumb.category === "navigation") {
    const from = pathOnly(data.from);
    const to = pathOnly(data.to);
    if (from) kept.from = from;
    if (to) kept.to = to;
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

const MEMORY_FIELDS = [
  "heapUsed",
  "heapSizeLimit",
  "heapUsedPct",
  "external",
  "rss",
  "rssPct",
  "uptimeSec",
  "heapUsedPctRounded",
  "rssPctRounded",
];
const HEAP_SPACE_FIELDS = ["sizeBytes", "usedBytes", "availableBytes"];
const TURN_DELTA_FIELDS = ["turn", "beforeBytes", "afterBytes", "deltaBytes", "durationMs", "at"];
const V8_HEAP_SPACES = new Set([
  "read_only_space",
  "new_space",
  "old_space",
  "code_space",
  "shared_space",
  "trusted_space",
  "shared_trusted_space",
  "map_space",
  "large_object_space",
  "code_large_object_space",
  "new_large_object_space",
  "shared_large_object_space",
  "trusted_large_object_space",
  "shared_trusted_large_object_space",
]);

function ownValue(input: unknown, key: string): unknown {
  if (input === null || typeof input !== "object") return undefined;
  return Object.getOwnPropertyDescriptor(input, key)?.value;
}

function pickMemoryNumbers(input: unknown, keys: string[]): Record<string, number> {
  const picked: Record<string, number> = {};
  for (const key of keys) {
    const value = ownValue(input, key);
    const minimum = key === "deltaBytes" ? -Number.MAX_SAFE_INTEGER : 0;
    if (typeof value === "number" && value >= minimum && value <= Number.MAX_SAFE_INTEGER) {
      picked[key] = value;
    }
  }
  return picked;
}

function scrubMemoryContext(event: Sentry.ErrorEvent): void {
  const input = event.extra ?? event.contexts?.memory;
  if (event.contexts) delete event.contexts.memory;
  if (event.tags?.source !== "heapWatchdog" || !input) return;

  const memory: Record<string, unknown> = pickMemoryNumbers(input, MEMORY_FIELDS);
  const spaces = ownValue(input, "heapSpaces");
  if (Array.isArray(spaces)) {
    const kept = [];
    for (let i = 0; i < Math.min(spaces.length, V8_HEAP_SPACES.size); i++) {
      const row = ownValue(spaces, String(i));
      const name = ownValue(row, "name");
      if (typeof name === "string" && V8_HEAP_SPACES.has(name)) {
        kept.push({ name, ...pickMemoryNumbers(row, HEAP_SPACE_FIELDS) });
      }
    }
    if (kept.length) memory.heapSpaces = kept;
  }
  const deltas = ownValue(input, "recentTurnDeltas");
  if (Array.isArray(deltas)) {
    const kept = [];
    for (let i = 0; i < Math.min(deltas.length, 10); i++) {
      const row = pickMemoryNumbers(ownValue(deltas, String(i)), TURN_DELTA_FIELDS);
      if (Object.keys(row).length) kept.push(row);
    }
    if (kept.length) memory.recentTurnDeltas = kept;
  }
  if (Object.keys(memory).length) {
    event.contexts = { ...event.contexts, memory };
  }
}

/**
 * Keep diagnostic stacks while removing account data from error payloads.
 * The only user field that survives is the opaque account id, so staff can
 * find a player's own errors from their report.
 */
export function scrubSentryEvent<T extends Sentry.ErrorEvent>(event: T): T {
  const userId = typeof event.user?.id === "string" ? event.user.id : undefined;
  delete event.user;
  if (userId) event.user = { id: userId };
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.headers;
    delete event.request.env;
    delete event.request.query_string;
    if (event.request.url) event.request.url = stripUrlSuffix(event.request.url);
  }
  for (const value of event.exception?.values ?? []) {
    if (value.value) value.value = stripEmails(value.value);
  }
  if (event.message) event.message = stripEmails(event.message);
  for (const crumb of event.breadcrumbs ?? []) {
    if (crumb.message) crumb.message = stripEmails(crumb.message);
    const data = scrubCrumbData(crumb);
    if (data) crumb.data = data;
    else delete crumb.data;
  }
  scrubMemoryContext(event);
  delete event.extra;
  return event;
}
