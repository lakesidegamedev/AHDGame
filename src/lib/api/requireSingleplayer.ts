import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { isLoopbackOrigin, isSingleplayer } from "@/lib/singleplayer";
import { errorResponse } from "@/lib/api/errors";
import { serverEnv } from "@/lib/config/read";

export const SINGLEPLAYER_OPERATOR_HEADER = "x-ahd-singleplayer-operator";

export function hasSingleplayerOperatorAccess(request: Request): boolean {
  const host = request.headers.get("host");
  if (!host || !isLoopbackOrigin(`http://${host}`)) return false;

  const env = serverEnv();
  const expected = env.SINGLEPLAYER_OPERATOR_TOKEN;
  const hostMode = env.SINGLEPLAYER_HOST?.toLowerCase();
  if (!expected) return hostMode !== "1" && hostMode !== "true";

  const presented = Buffer.from(request.headers.get(SINGLEPLAYER_OPERATOR_HEADER) ?? "");
  const secret = Buffer.from(expected);
  return presented.length === secret.length && timingSafeEqual(presented, secret);
}

/**
 * The launcher vouches for loopback connections when a world is shared on the LAN.
 */
export function requireSingleplayer(request: Request): NextResponse | null {
  if (!isSingleplayer()) {
    return new NextResponse(null, { status: 404 });
  }
  if (!hasSingleplayerOperatorAccess(request)) {
    return errorResponse(403, "Singleplayer controls require local operator access");
  }
  return null;
}
