import type { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api/errors";
import { timingSafeCompare } from "@/lib/api/timingSafeCompare";
import { authConfig } from "@/lib/config/auth";

const BEARER_PREFIX = "Bearer ";
const MIN_TOKEN_LENGTH = 32;

export type WorldAccessAuthResult = { ok: true } | { ok: false; response: NextResponse };

/**
 * Authenticates internal world-access requests using a dedicated bearer token.
 * Fails closed when unconfigured or shorter than 32 characters.
 */
export async function requireWorldAccessToken(request: Request): Promise<WorldAccessAuthResult> {
  const secret = authConfig.worldAccessInternalToken();
  if (!secret || secret.length < MIN_TOKEN_LENGTH) {
    return {
      ok: false,
      response: errorResponse(503, "World access internal API token is not configured."),
    };
  }
  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.startsWith(BEARER_PREFIX)) {
    return { ok: false, response: errorResponse(401, "Unauthorized") };
  }
  const presented = authHeader.slice(BEARER_PREFIX.length);
  if (!timingSafeCompare(presented, secret)) {
    return { ok: false, response: errorResponse(401, "Unauthorized") };
  }
  return { ok: true };
}
