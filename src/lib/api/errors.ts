/**
 * Structured API error handling.
 * Use for consistent error responses across routes.
 */
import * as Sentry from "@sentry/nextjs";
import { NextResponse } from "next/server";
import { alertOps } from "@/lib/observability/alertOps";
import { PartyTerritoryError } from "@/lib/parties/territoryErrors";
import {
  defaultMessageFor,
  errorCodeForStatus,
  newRequestRef,
  type ApiErrorBody,
} from "@/lib/errors/catalog";
import { logger } from "@/lib/observability/logger";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = "ApiError";
  }

  /** Shared error envelope: always carries a catalog code and a ref. */
  toJson(ref: string = newRequestRef()): ApiErrorBody {
    const body: ApiErrorBody = {
      error: this.message,
      code: this.code ?? errorCodeForStatus(this.status),
      ref,
    };
    if (this.details !== undefined) body.details = this.details;
    return body;
  }
}

/**
 * Build a shared-envelope error response for routes that answer with a
 * specific status and message instead of throwing. Prefer this over a
 * hand-rolled `NextResponse.json({ error }, { status })` so the client always
 * gets a catalog `code` and a `ref`.
 */
export function errorResponse(
  status: number,
  message: unknown,
  options: {
    code?: string;
    details?: unknown;
    headers?: HeadersInit;
    /** Extra top-level body fields (retry hints, counters). Never override the envelope. */
    extra?: Record<string, unknown>;
  } = {}
): NextResponse {
  // Call sites forward upstream validation results whose message can be
  // missing; fall back to the catalog copy for the status rather than ship an
  // empty error. Structured (non-string) messages are passed through as-is so
  // clients that already read them keep working.
  const text =
    typeof message === "string" && message.length > 0
      ? message
      : message !== null && typeof message === "object"
        ? message
        : defaultMessageFor(options.code ?? errorCodeForStatus(status));
  const envelope = new ApiError(status, "", options.code, options.details).toJson();
  const body = { ...options.extra, ...envelope, error: text };
  return NextResponse.json(body, { status, headers: options.headers });
}

/**
 * Respond with a body produced by a command layer whose status is only known at
 * runtime. Success statuses pass through untouched; error statuses (>= 400)
 * gain the shared envelope (`code`, `ref`, and an `error` string) while every
 * field the command already returned is preserved.
 */
export function statusResponse(
  status: number,
  body: unknown,
  options: { headers?: HeadersInit } = {}
): NextResponse {
  if (status < 400 || body === null || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(body, { status, headers: options.headers });
  }
  const { error, code, ...rest } = body as Record<string, unknown>;
  return errorResponse(status, error, {
    code: typeof code === "string" ? code : undefined,
    extra: rest,
    headers: options.headers,
  });
}

/**
 * Create a 400 Bad Request error.
 */
export function badRequest(message: string, details?: unknown): ApiError {
  return new ApiError(400, message, "BAD_REQUEST", details);
}

/**
 * Create a 401 Unauthorized error.
 */
export function unauthorized(message = "Authentication required"): ApiError {
  return new ApiError(401, message, "UNAUTHORIZED");
}

/**
 * Create a 403 Forbidden error.
 */
export function forbidden(message = "Forbidden"): ApiError {
  return new ApiError(403, message, "FORBIDDEN");
}

/**
 * Create a 404 Not Found error.
 */
export function notFound(message = "Not found"): ApiError {
  return new ApiError(404, message, "NOT_FOUND");
}

/**
 * Create a 409 Conflict error.
 */
export function conflict(message: string, details?: unknown): ApiError {
  return new ApiError(409, message, "CONFLICT", details);
}

/**
 * Detect a MongoDB duplicate-key error (E11000) by shape, without
 * importing the driver type — keeps this helper usable from edge runtimes
 * and avoids coupling tests to mongodb-internal classes.
 */
export function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === 11000 || code === "11000";
}

/**
 * Create a 500 Internal Server Error.
 * Log the underlying error server-side; return generic message to client.
 */
export function internalError(message = "Internal server error", cause?: unknown): ApiError {
  if (cause) {
    logger.error("ApiError", message, process.env.NODE_ENV === "development" ? cause : undefined);
  }
  return new ApiError(500, message, "INTERNAL_ERROR");
}

/**
 * True for errors that indicate a fault (infrastructure or programming bug)
 * rather than a user-facing validation message. Use to decide whether a
 * command-engine throw should be surfaced as a clean 4xx (validation) or routed
 * to {@link handleRouteError} for capture (genuine failure). Without this, the
 * common `catch → 400 with err.message` idiom masks DB/infra failures as
 * validation errors that never reach Sentry.
 */
export function isUnexpectedError(error: unknown): boolean {
  if (error instanceof ApiError) return false;
  if (
    error instanceof TypeError ||
    error instanceof RangeError ||
    error instanceof ReferenceError
  ) {
    return true;
  }
  // MongoServerError and Node system errors carry a numeric `code`.
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "number"
  );
}

/**
 * Optional diagnostic context for {@link handleRouteError}. Pass `request` (and
 * optionally a static `route` template like "/api/bonds/[bondId]") so the
 * captured event is tagged with the endpoint and HTTP method instead of landing
 * as an anonymous "Unhandled error". `extra` carries relevant entity ids
 * (corpId, bondId, amount) for forensic reconstruction.
 */
export interface RouteErrorContext {
  request?: Request;
  route?: string;
  extra?: Record<string, unknown>;
}

/**
 * Handle an error in an API route: if it's ApiError, return its JSON response.
 * Otherwise tag, capture to Sentry, and return 500.
 *
 * User attribution is set centrally by the auth guards (see
 * `setUserContext` in @/lib/observability/context), so captured events are
 * already tied to a user; this adds endpoint/method/entity context.
 */
export function handleRouteError(error: unknown, context?: RouteErrorContext): NextResponse {
  if (error instanceof PartyTerritoryError) return errorResponse(409, error.message);
  // A funded treasury paying from cash it does not have is a game state, not a
  // fault: tell the player instead of returning a server error. Matched by name
  // so this module does not import the treasury code.
  if (error instanceof Error && error.name === "InsufficientFundedTreasuryCash") {
    return errorResponse(
      409,
      "The treasury does not have enough cash on hand to pay for this right now."
    );
  }
  if (error instanceof ApiError) {
    // Expected 4xx business errors are returned to the client and intentionally
    // NOT sent to Sentry — they are not faults.
    return NextResponse.json(error.toJson(), { status: error.status });
  }

  const tags: Record<string, string | boolean> = { component: "api" };
  if (context?.request) {
    tags["http.method"] = context.request.method;
    try {
      tags["http.route"] = context.route ?? new URL(context.request.url).pathname;
    } catch {
      if (context.route) tags["http.route"] = context.route;
    }
  } else if (context?.route) {
    tags["http.route"] = context.route;
  }
  if (isDuplicateKeyError(error)) tags["db.duplicateKey"] = true;
  tags["error.code"] = "INTERNAL_ERROR";

  // Capture explicitly so the response can reference the event ID.
  logger.warn("api", "Unhandled error", { error, tags });
  const eventId = Sentry.captureException(error, { tags, extra: context?.extra });
  alertOps(error, { tags, extra: context?.extra });
  const apiErr = new ApiError(
    500,
    process.env.NODE_ENV === "development" && error instanceof Error
      ? error.message
      : "Internal server error",
    "INTERNAL_ERROR"
  );
  const ref = eventId || newRequestRef();
  return NextResponse.json(
    { ...apiErr.toJson(ref), ...(eventId ? { eventId } : {}) },
    { status: 500 }
  );
}
