import { deploymentTagSlug } from "@/lib/config/deployment";
import { serverEnv } from "@/lib/config/read";

const LIVE_COOKIE_TAG = "ahd-production";

function defaultCookieTag(env: Record<string, string | undefined>): string {
  if (
    env.NODE_ENV !== "production" ||
    env.SINGLEPLAYER === "1" ||
    env.SINGLEPLAYER?.toLowerCase() === "true"
  ) {
    return "local";
  }

  if (env.AHD_DEPLOYMENT_ENVIRONMENT) {
    return env.AHD_DEPLOYMENT_ENVIRONMENT === "production"
      ? LIVE_COOKIE_TAG
      : env.AHD_DEPLOYMENT_ENVIRONMENT;
  }

  try {
    const host = new URL(env.NEXT_PUBLIC_BASE_URL ?? "").hostname;
    if (host === "ahousedividedgame.com" || host === "www.ahousedividedgame.com") {
      return LIVE_COOKIE_TAG;
    }
  } catch {
    // Unmarked builds use the local cookie name.
  }
  return "local";
}

/** A deployment tag isolates cookies that share a registrable domain. */
export function computeAuthCookieName(
  env: Record<string, string | undefined> = serverEnv()
): string {
  const tag =
    env.AHD_AUTH_COOKIE_TAG?.trim() ||
    env.AHD_SERVICE_NAME?.trim() ||
    (env.RAILWAY_SERVICE_NAME ?? env.RAILWAY_ENVIRONMENT_NAME ?? defaultCookieTag(env));
  return `auth-token-${deploymentTagSlug(tag)}`;
}

export const AUTH_COOKIE_NAME = computeAuthCookieName();
