import type { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api/errors";
import { timingSafeCompare } from "@/lib/api/timingSafeCompare";
import { servicesConfig } from "@/lib/config/services";

const BEARER_PREFIX = "Bearer ";
const MIN_TOKEN_LENGTH = 16;

export type AntagonistAuthResult = { ok: true } | { ok: false; response: NextResponse };

/**
 * Authenticates internal Project Evil Keir bridge requests using a scoped
 * bearer token. Fails closed when the token is unconfigured or too short.
 */
export async function requireAntagonistToken(request: Request): Promise<AntagonistAuthResult> {
  const secret = servicesConfig.antagonistInternalToken();
  if (!secret || secret.length < MIN_TOKEN_LENGTH) {
    return {
      ok: false,
      response: errorResponse(503, "Antagonist internal API token is not configured."),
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
