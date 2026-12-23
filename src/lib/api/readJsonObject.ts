/** Reply shapes accepted by auth forms. */
export interface JsonObject {
  error?: string;
  message?: string;
  code?: string;
  ref?: string;
  reason?: string;
  unifiedRedirect?: string;
  lakesideHop?: string;
  user?: { role: string; isAdmin: boolean; hasCompletedSetup: boolean };
}

export interface JsonObjectResult<T extends object> {
  ok: boolean;
  data: T | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads a fetch reply as a JSON object. `data` is null when the body is not a JSON object
 * (an HTML error page, an empty or cut body), so callers show a plain retry message
 * instead of the browser's raw parse error.
 */
export async function readJsonObject<T extends object = JsonObject>(res: {
  ok: boolean;
  json: () => Promise<unknown>;
}): Promise<JsonObjectResult<T>> {
  try {
    const parsed: unknown = await res.json();
    if (!isObject(parsed)) return { ok: false, data: null };
    return { ok: res.ok, data: parsed as T };
  } catch {
    return { ok: false, data: null };
  }
}
