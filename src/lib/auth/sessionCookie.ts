import { headers } from "next/headers";
import { authConfig } from "@/lib/config/auth";
import { deploymentEnvironment } from "@/lib/config/deployment";
import { serverEnv } from "@/lib/config/read";
import { runtimeConfig } from "@/lib/config/runtime";
import { isSingleplayer } from "@/lib/singleplayer";

const CANONICAL_COOKIE_DOMAIN = ".ahousedividedgame.com";

function resolveCookieDomainFromHostname(hostname: string | null | undefined): string | undefined {
  if (!hostname) return undefined;
  const host = hostname.trim().toLowerCase();
  const colon = host.lastIndexOf(":");
  const port = host.slice(colon + 1);
  const normalizedHost =
    colon >= 0 && port && [...port].every((digit) => digit >= "0" && digit <= "9")
      ? host.slice(0, colon)
      : host;
  if (!normalizedHost) return undefined;

  return normalizedHost === "ahousedividedgame.com" ||
    normalizedHost.endsWith(".ahousedividedgame.com")
    ? CANONICAL_COOKIE_DOMAIN
    : undefined;
}

/** Scan a possibly comma-separated host list (X-Forwarded-Host can be multi-valued). */
function resolveCookieDomainFromHostHeader(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  for (const part of raw.split(",")) {
    const domain = resolveCookieDomainFromHostname(part);
    if (domain) return domain;
  }
  return undefined;
}

function resolveCookieDomainFromBaseUrl(baseUrl: string | undefined): string | undefined {
  if (!baseUrl) return undefined;

  try {
    return resolveCookieDomainFromHostname(new URL(baseUrl).hostname);
  } catch {
    return undefined;
  }
}

/** Share the session with the first-party sign-in service. */
async function getCookieDomain(): Promise<string | undefined> {
  try {
    const headerStore = await headers();
    for (const headerName of ["host", "x-forwarded-host"] as const) {
      const domain = resolveCookieDomainFromHostHeader(headerStore.get(headerName));
      if (domain) return domain;
    }
  } catch {
    // Utility code may run without a request.
  }

  return (
    resolveCookieDomainFromBaseUrl(runtimeConfig.publicBaseUrl()?.trim()) ??
    (deploymentEnvironment(serverEnv()) ? CANONICAL_COOKIE_DOMAIN : undefined)
  );
}

export async function getSessionCookieOptions({
  maxAge = 60 * 60 * 24 * 7,
  path = "/",
}: { maxAge?: number; path?: string } = {}) {
  const local = isSingleplayer();
  const domain = local || authConfig.cookieHostOnly() ? undefined : await getCookieDomain();

  return {
    httpOnly: true,
    // Offline and LAN play serve plain HTTP.
    secure: !local && runtimeConfig.nodeEnv() === "production",
    sameSite: "lax" as const,
    maxAge,
    path,
    ...(domain ? { domain } : {}),
  };
}
