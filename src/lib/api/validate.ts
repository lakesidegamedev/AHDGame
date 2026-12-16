import { z } from "zod";
import { HEX_OBJECT_ID_REGEX } from "@/lib/utils/objectIdHex";

/** Default request-body size cap (bytes) enforced by {@link parseJsonBody}. */
export const DEFAULT_MAX_BODY_BYTES = 256 * 1024;

/** Read at most maxBytes of UTF-8 text. A null result means the body exceeded the cap. */
export async function readBoundedBody(request: Request, maxBytes: number): Promise<string | null> {
  const declaredLength = Number(request.headers?.get("content-length"));
  if (declaredLength > maxBytes) return null;

  if (!request.body) {
    const text = (await request.text?.()) ?? "";
    return new TextEncoder().encode(text).byteLength > maxBytes ? null : text;
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        // A slow or failed cancellation should still produce the size error.
        void reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/** Read capped JSON and validate it with Zod. */
export async function parseJsonBody<S extends z.ZodType>(
  request: Request,
  schema: S,
  options?: { maxBytes?: number; allowEmpty?: boolean }
): Promise<
  { success: true; data: z.output<S> } | { success: false; error: string; status: number }
> {
  let raw: unknown;
  try {
    const text = await readBoundedBody(request, options?.maxBytes ?? DEFAULT_MAX_BODY_BYTES);
    if (text === null) {
      return { success: false, error: "Request body too large", status: 413 };
    }
    raw = options?.allowEmpty && text.trim() === "" ? {} : JSON.parse(text);
  } catch {
    return { success: false, error: "Invalid JSON body", status: 400 };
  }

  const result = schema.safeParse(raw);
  if (result.success) {
    return { success: true, data: result.data };
  }

  const first = result.error.issues[0];
  const path = first?.path?.join(".") || "body";
  const message = first ? `${path}: ${first.message}` : "Validation failed";
  return { success: false, error: message, status: 400 };
}

/**
 * Safely parse a multipart/form-data request body.
 *
 * Malformed, truncated, or aborted multipart uploads return a 400.
 */
export async function parseFormData(
  request: Request
): Promise<{ success: true; data: FormData } | { success: false; error: string; status: number }> {
  try {
    const data = await request.formData();
    return { success: true, data };
  } catch {
    return { success: false, error: "Invalid or malformed form data", status: 400 };
  }
}

/**
 * Parse a positive integer from URLSearchParams, clamped to [min, max].
 * Non-finite or NaN values use `defaultValue` (also clamped).
 */
export function parseBoundedIntParam(
  searchParams: URLSearchParams,
  key: string,
  defaultValue: number,
  min: number,
  max: number
): number {
  const raw = searchParams.get(key);
  const parsed = parseInt(raw ?? String(defaultValue), 10);
  const base = Number.isFinite(parsed) ? parsed : defaultValue;
  return Math.min(max, Math.max(min, base));
}

/** Common schemas for reuse */
export const schemas = {
  objectId: z.string().regex(HEX_OBJECT_ID_REGEX, "Invalid ID format"),
  /** Same pattern as {@link schemas.objectId}; distinct message for NPP-scoped fields. */
  nppObjectId: z.string().regex(HEX_OBJECT_ID_REGEX, "Invalid NPP ID format"),
  email: z.string().email("Invalid email"),
  password: z.string().min(1, "Password required"),
  username: z
    .string()
    .min(3, "Username must be at least 3 characters")
    .max(20, "Username must be at most 20 characters")
    .regex(/^[a-zA-Z0-9_]+$/, "Username can only contain letters, numbers, and underscores"),
};
