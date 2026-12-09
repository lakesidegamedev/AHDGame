import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { logger } from "@/lib/observability/logger";
import {
  ApiError,
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  isDuplicateKeyError,
  internalError,
  handleRouteError,
  errorResponse,
  statusResponse,
} from "./errors";

// Mock NextResponse and Sentry
vi.mock("next/server", () => ({
  NextResponse: {
    json: vi.fn((data, init) => ({
      _type: "mock-next-response",
      data,
      status: init?.status,
    })),
  },
}));

vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

describe("ApiError", () => {
  describe("constructor", () => {
    it("creates error with status, message, and optional code/details", () => {
      const error = new ApiError(400, "Bad request", "BAD_REQUEST", { field: "email" });
      expect(error.status).toBe(400);
      expect(error.message).toBe("Bad request");
      expect(error.code).toBe("BAD_REQUEST");
      expect(error.details).toEqual({ field: "email" });
      expect(error.name).toBe("ApiError");
    });

    it("creates error without code or details", () => {
      const error = new ApiError(404, "Not found");
      expect(error.status).toBe(404);
      expect(error.message).toBe("Not found");
      expect(error.code).toBeUndefined();
      expect(error.details).toBeUndefined();
    });
  });

  describe("toJson", () => {
    it("includes error message always", () => {
      const error = new ApiError(400, "Something went wrong");
      expect(error.toJson("r1")).toEqual({
        error: "Something went wrong",
        code: "BAD_REQUEST",
        ref: "r1",
      });
    });

    it("includes code when provided", () => {
      const error = new ApiError(400, "Bad request", "BAD_REQUEST");
      expect(error.toJson("r1")).toEqual({ error: "Bad request", code: "BAD_REQUEST", ref: "r1" });
    });

    it("includes details when provided", () => {
      const error = new ApiError(400, "Validation failed", "VALIDATION_ERROR", {
        field: "email",
        reason: "Invalid format",
      });
      expect(error.toJson("r1")).toEqual({
        error: "Validation failed",
        code: "VALIDATION_ERROR",
        ref: "r1",
        details: { field: "email", reason: "Invalid format" },
      });
    });

    it("falls back to the status catalog code and generates a ref", () => {
      const error = new ApiError(404, "Not found");
      const body = error.toJson();
      expect(body).toMatchObject({ error: "Not found", code: "NOT_FOUND" });
      expect(typeof body.ref).toBe("string");
      expect(body.ref).not.toBe("");
    });
  });
});

describe("error helpers", () => {
  it("badRequest creates 400 ApiError with BAD_REQUEST code", () => {
    const error = badRequest("Invalid email");
    expect(error.status).toBe(400);
    expect(error.message).toBe("Invalid email");
    expect(error.code).toBe("BAD_REQUEST");
  });

  it("badRequest includes details when provided", () => {
    const error = badRequest("Validation failed", { field: "email" });
    expect(error.details).toEqual({ field: "email" });
  });

  it("unauthorized creates 401 ApiError with default message", () => {
    const error = unauthorized();
    expect(error.status).toBe(401);
    expect(error.message).toBe("Authentication required");
    expect(error.code).toBe("UNAUTHORIZED");
  });

  it("unauthorized accepts custom message", () => {
    const error = unauthorized("Session expired");
    expect(error.message).toBe("Session expired");
  });

  it("forbidden creates 403 ApiError with default message", () => {
    const error = forbidden();
    expect(error.status).toBe(403);
    expect(error.message).toBe("Forbidden");
    expect(error.code).toBe("FORBIDDEN");
  });

  it("forbidden accepts custom message", () => {
    const error = forbidden("Admin access required");
    expect(error.message).toBe("Admin access required");
  });

  it("notFound creates 404 ApiError with default message", () => {
    const error = notFound();
    expect(error.status).toBe(404);
    expect(error.message).toBe("Not found");
    expect(error.code).toBe("NOT_FOUND");
  });

  it("notFound accepts custom message", () => {
    const error = notFound("User not found");
    expect(error.message).toBe("User not found");
  });

  it("internalError creates 500 ApiError with provided message", () => {
    const error = internalError("Database connection failed");
    expect(error.status).toBe(500);
    expect(error.message).toBe("Database connection failed");
    expect(error.code).toBe("INTERNAL_ERROR");
  });

  it("conflict creates 409 ApiError with CONFLICT code", () => {
    const error = conflict("Resource already exists");
    expect(error.status).toBe(409);
    expect(error.message).toBe("Resource already exists");
    expect(error.code).toBe("CONFLICT");
  });
});

describe("isDuplicateKeyError", () => {
  it("returns true for MongoDB driver E11000 errors (code: 11000)", () => {
    const err = Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
    expect(isDuplicateKeyError(err)).toBe(true);
  });

  it("returns true when code is the string '11000'", () => {
    const err = Object.assign(new Error("E11000 duplicate key"), { code: "11000" });
    expect(isDuplicateKeyError(err)).toBe(true);
  });

  it("returns false for other Mongo error codes", () => {
    const err = Object.assign(new Error("network error"), { code: 11602 });
    expect(isDuplicateKeyError(err)).toBe(false);
  });

  it("returns false for non-object values", () => {
    expect(isDuplicateKeyError(null)).toBe(false);
    expect(isDuplicateKeyError(undefined)).toBe(false);
    expect(isDuplicateKeyError("boom")).toBe(false);
    expect(isDuplicateKeyError(11000)).toBe(false);
  });
});

describe("handleRouteError", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(logger, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("returns ApiError response for ApiError instances", () => {
    const apiError = badRequest("Invalid input");
    const result = handleRouteError(apiError);
    expect(result.status).toBe(400);
    const body = (result as any).data;
    expect(body.error).toBe("Invalid input");
    expect(body.code).toBe("BAD_REQUEST");
  });

  it("tells the player a funded treasury is short instead of returning a server error", () => {
    const error = new Error("Funded Treasury cash cannot cover 69415478660 for US");
    error.name = "InsufficientFundedTreasuryCash";
    const result = handleRouteError(error);
    expect(result.status).toBe(409);
    expect((result as any).data.error).toMatch(/treasury does not have enough cash/);
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it("returns 500 response for non-Error objects", () => {
    const result = handleRouteError("string error");
    expect(result.status).toBe(500);
    const body = (result as any).data;
    expect(body.error).toBe("Internal server error");
    expect(body.code).toBe("INTERNAL_ERROR");
  });

  it("returns the captured event ID so a player can reference a server failure", () => {
    vi.mocked(Sentry.captureException).mockReturnValueOnce("1234567890abcdef1234567890abcdef");
    const error = new Error("private diagnostic");
    const result = handleRouteError(error, {
      request: new Request("https://example.test/api/bonds/123", { method: "POST" }),
      route: "/api/bonds/[bondId]",
      extra: { bondId: "123" },
    });
    expect(Sentry.captureException).toHaveBeenCalledExactlyOnceWith(error, {
      tags: {
        component: "api",
        "http.method": "POST",
        "http.route": "/api/bonds/[bondId]",
        "error.code": "INTERNAL_ERROR",
      },
      extra: { bondId: "123" },
    });
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
    expect((result as any).data).toMatchObject({
      error: "Internal server error",
      code: "INTERNAL_ERROR",
      eventId: "1234567890abcdef1234567890abcdef",
      ref: "1234567890abcdef1234567890abcdef",
    });
  });

  it("returns 500 response with message for Error objects in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    const error = new Error("Detailed internal error");
    const result = handleRouteError(error);
    expect(result.status).toBe(500);
    const body = (result as any).data;
    expect(body.error).toBe("Detailed internal error");
  });

  it("returns 500 response with generic message for Error objects in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    const error = new Error("Detailed internal error");
    const result = handleRouteError(error);
    expect(result.status).toBe(500);
    const body = (result as any).data;
    expect(body.error).toBe("Internal server error");
  });
});

describe("errorResponse", () => {
  it("wraps message in the shared envelope with a status-derived code and a ref", () => {
    const res = errorResponse(404, "Missing");
    expect(res.status).toBe(404);
    expect((res as any).data).toMatchObject({ error: "Missing", code: "NOT_FOUND" });
    expect(typeof (res as any).data.ref).toBe("string");
  });

  it("honors a custom code and falls back to catalog copy for empty messages", () => {
    const custom = errorResponse(409, "Busy", { code: "TURN_IN_PROGRESS" });
    expect((custom as any).data.code).toBe("TURN_IN_PROGRESS");
    const empty = errorResponse(429, undefined);
    expect((empty as any).data.error).toMatch(/too many requests/i);
  });

  it("keeps extra top-level fields and cannot be overridden by them", () => {
    const res = errorResponse(409, "Locked", { extra: { turnsRemaining: 3, code: "NOPE" } });
    expect((res as any).data).toMatchObject({
      error: "Locked",
      turnsRemaining: 3,
      code: "CONFLICT",
    });
  });

  it("passes structured messages through unchanged", () => {
    const res = errorResponse(400, { fieldErrors: { a: ["bad"] } });
    expect((res as any).data.error).toEqual({ fieldErrors: { a: ["bad"] } });
    expect((res as any).data.code).toBe("BAD_REQUEST");
  });
});

describe("statusResponse", () => {
  it("leaves success statuses untouched", () => {
    const res = statusResponse(200, { ok: true });
    expect((res as any).data).toEqual({ ok: true });
  });

  it("adds code and ref to error statuses and keeps command fields", () => {
    const res = statusResponse(422, { error: "Nope", reason: "cap" });
    expect(res.status).toBe(422);
    expect((res as any).data).toMatchObject({ error: "Nope", reason: "cap" });
    expect(typeof (res as any).data.code).toBe("string");
    expect(typeof (res as any).data.ref).toBe("string");
  });
});
