import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { authConfig } from "@/lib/config/auth";
import { runtimeConfig } from "@/lib/config/runtime";
import { getBaseUrl } from "@/lib/utils/network";
import {
  BROKER_STATE_COOKIE,
  isBrokerSsoConfigured,
  sanitizeReturnPath,
} from "@/lib/auth/brokerSso";

const PRIVATE_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

/** GET /api/auth/broker/login: start 1-click SSO via the Lakeside auth broker. */
export async function GET(request: Request) {
  if (!isBrokerSsoConfigured()) {
    return new NextResponse(null, { status: 404, headers: PRIVATE_HEADERS });
  }

  const brokerOrigin = trimTrailingSlashes(authConfig.brokerOrigin()!);
  const url = new URL(request.url);
  const returnTo =
    sanitizeReturnPath(url.searchParams.get("returnTo")) ??
    sanitizeReturnPath(url.searchParams.get("returnUrl"));
  const state = randomBytes(32).toString("base64url");
  const baseUrl = trimTrailingSlashes(runtimeConfig.publicBaseUrl() || getBaseUrl(request));
  const callbackUrl = new URL("/api/auth/broker/callback", baseUrl);
  callbackUrl.searchParams.set("state", state);

  const redirectTarget = new URL("/auth/ahd", brokerOrigin);
  redirectTarget.searchParams.set("return", callbackUrl.toString());

  const response = NextResponse.redirect(redirectTarget, { headers: PRIVATE_HEADERS });
  response.cookies.set(
    BROKER_STATE_COOKIE,
    JSON.stringify({ state, returnTo }),
    {
      httpOnly: true,
      sameSite: "lax",
      secure: runtimeConfig.nodeEnv() === "production" || baseUrl.startsWith("https://"),
      path: "/api/auth/broker/callback",
      maxAge: 300,
    }
  );
  return response;
}
