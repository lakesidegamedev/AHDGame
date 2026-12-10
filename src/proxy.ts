import { canonicalCanadianPlayerUrl } from "@/lib/countries/ca/regionCodes";
import { NextResponse } from "next/server";
import { REQUEST_METHOD_HEADER } from "@/lib/staff/rules";
import { legacyRedirect } from "@/lib/staff/panelRegistry";
import type { NextRequest } from "next/server";
import { SignJWT } from "jose";
import { getCachedMaintenanceStatus, isMaintenanceBypassPath } from "@/lib/maintenanceStatus";
import { getCachedPublicViewingMode, isPublicApiReadBypassPath } from "@/lib/publicViewing";
import { AUTH_COOKIE_NAME } from "@/lib/authCookieName";
import { CHARACTER_GATE_COOKIE, isCharacterGatedPath } from "@/lib/auth/characterGate";
import { isLoopbackOrigin, isSingleplayer, singleplayerSessionClaims } from "@/lib/singleplayer";
import { getAuthUserFromToken, verifyAuthToken, type AuthUser } from "@/lib/auth";
import { legacyStockMarketRedirectUrl } from "@/lib/market/legacyStockMarketRedirect";
import { errorResponse } from "@/lib/api/errors";
import {
  ACQUISITION_COOKIE,
  ACQUISITION_COOKIE_MAX_AGE_SECONDS,
  acquisitionFromRequest,
  serializeAcquisition,
} from "@/lib/analytics/acquisition";
import { authConfig } from "@/lib/config/auth";
import { clientIpFromRequest } from "@/lib/utils/network";
import { shouldServeStaticLanding } from "@/lib/landing/rules/staticLandingEligibility";
import {
  isClientShellUserAgent,
  isInAppWebViewUserAgent,
  isStoreAppUserAgent,
} from "@/lib/displayMode";
import { classifyIp } from "@/lib/vpn/detection";
import {
  VPN_BLOCKED_CODE,
  VPN_BLOCKED_MESSAGE,
  isVpnGateAllowedWritePath,
  shouldBlockVpnRequest,
} from "@/lib/vpn/gate";
import { logger } from "@/lib/observability/logger";

// Well-known root files that must never be rewritten under /wiki on the
// subdomain — /robots.txt would otherwise hit the wiki [slug] route and serve
// an HTML "Not Found" page instead of the metadata route.
const WIKI_PASSTHROUGH_PATHS = new Set(["/robots.txt", "/sitemap.xml", "/manifest.webmanifest"]);

/**
 * Keep the raw Railway host (and any other non-canonical *.up.railway.app host)
 * out of the search index — it serves a full duplicate of the site.
 */
function withRailwayNoindex(response: NextResponse, host: string): NextResponse {
  if (host.endsWith(".up.railway.app")) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return response;
}

/**
 * Resolve the presented session against the current account record.
 *
 * Shared validation lives in `@/lib/auth`: strict JWT and DB account checks
 * for bans, deletion, revocation and current staff roles. Returns null
 * for absent, invalid, deleted, banned, or revoked sessions. Throws when a
 * dependency (JWT secret, DB) fails so callers fail closed with 503 without
 * clearing cookies.
 */
async function getSessionUser(request: NextRequest): Promise<AuthUser | null> {
  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  if (!token) return null;
  return getAuthUserFromToken(token);
}

async function requestIsAdmin(request: NextRequest): Promise<boolean> {
  const user = await getSessionUser(request);
  return user?.isAdmin === true;
}

/**
 * Forward an API request with the real HTTP method stamped into a header the
 * route guards read. The header is always overwritten here, so a client cannot
 * supply it; the read-only staff role is denied whenever it is missing.
 */
function apiPassthrough(request: NextRequest): NextResponse {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(REQUEST_METHOD_HEADER, request.method.toUpperCase());
  return NextResponse.next({ request: { headers: requestHeaders } });
}

/**
 * Read-gate for internal API routes. When "public viewing mode" is off, anonymous
 * GET/HEAD requests to internal routes are rejected so scrapers can't treat the
 * page-serving JSON endpoints as a free, unauthenticated API. Writes keep their
 * own per-route auth; self-protected and pre-login namespaces stay reachable.
 */
async function handleApiReadGate(request: NextRequest): Promise<NextResponse> {
  const method = request.method.toUpperCase();
  // Only reads are gated here. Mutating routes enforce their own auth; the
  // VPN gate is the one write check that runs centrally.
  if (method !== "GET" && method !== "HEAD") return handleApiWriteGate(request);

  // Default-on flag: a DB blip fails open (never 401 every read on a hiccup).
  let publicViewing = true;
  try {
    publicViewing = await getCachedPublicViewingMode();
  } catch (err) {
    logger.warn("proxy", "Public-viewing lookup failed. Allowing read.", { error: err });
    return apiPassthrough(request);
  }
  if (publicViewing) return apiPassthrough(request);

  const { pathname } = request.nextUrl;
  // Self-protected (own key/token/signature) or pre-login/asset namespaces.
  if (isPublicApiReadBypassPath(pathname)) return apiPassthrough(request);

  // Any current-account session may read. Deleted, banned, or revoked
  // sessions resolve to null and stay denied. A dependency failure fails
  // closed with 503 and never clears cookies.
  try {
    if (await getSessionUser(request)) return apiPassthrough(request);
  } catch {
    logger.warn("proxy", "Session lookup failed. Denying request.");
    return errorResponse(503, "Authentication service unavailable. Try again.", {
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  return errorResponse(401, "Public viewing is disabled. Sign in to view this content.", {
    headers: { "Cache-Control": "private, no-store" },
  });
}

/**
 * VPN gate for writes. A signed-in player connecting through a VPN who has not
 * been whitelisted by staff may sign in and change account settings, but every
 * game action is refused. Cheap checks run first: allowed paths and non-VPN
 * connections never touch the session. Fails open on any lookup error.
 */
async function handleApiWriteGate(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  if (!request.cookies.has(AUTH_COOKIE_NAME) || isVpnGateAllowedWritePath(pathname)) {
    return apiPassthrough(request);
  }
  try {
    const classification = await classifyIp(clientIpFromRequest(request));
    if (classification !== "vpn") return apiPassthrough(request);
    const user = await getSessionUser(request);
    if (shouldBlockVpnRequest({ method: request.method, pathname, user, classification })) {
      return errorResponse(403, VPN_BLOCKED_MESSAGE, {
        code: VPN_BLOCKED_CODE,
        headers: { "Cache-Control": "private, no-store" },
      });
    }
  } catch {
    // Fail open: a lookup failure must never block writes.
  }
  return apiPassthrough(request);
}

/**
 * Inject the current pathname/search into request headers so server components
 * can read them via headers() without client-only workarounds.
 */
function passthrough(request: NextRequest): NextResponse {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-pathname", request.nextUrl.pathname);
  requestHeaders.set("x-search", request.nextUrl.search);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

/**
 * Remember where a logged-out visitor first arrived from (see
 * @/lib/analytics/acquisition). Set once; never overwritten, never for a
 * signed-in request, and only when the visit is external or tagged.
 */
function withAcquisitionCookie(
  request: NextRequest,
  response: NextResponse,
  host: string
): NextResponse {
  const hasAuth = request.cookies.has(AUTH_COOKIE_NAME);
  if (hasAuth || request.method !== "GET" || request.cookies.has(ACQUISITION_COOKIE)) {
    return response;
  }
  const onWikiHost = host.startsWith("wiki.");
  const acquisition = acquisitionFromRequest({
    pathname: onWikiHost ? "/wiki" : request.nextUrl.pathname,
    searchParams: request.nextUrl.searchParams,
    referer: request.headers.get("referer"),
  });
  if (!acquisition) return response;
  response.cookies.set(ACQUISITION_COOKIE, serializeAcquisition(acquisition), {
    httpOnly: true,
    secure: request.nextUrl.protocol === "https:",
    sameSite: "lax",
    path: "/",
    maxAge: ACQUISITION_COOKIE_MAX_AGE_SECONDS,
    // Shared with the wiki subdomain, where search traffic often lands first.
    ...(/(^|\.)ahousedividedgame\.com$/.test(host.split(":")[0])
      ? { domain: "ahousedividedgame.com" }
      : {}),
  });
  return response;
}

/** `/api/auth/<provider>/callback`: safe to move between hosts as a GET. */
const OAUTH_CALLBACK_PATH = /^\/api\/auth\/(discord|google|apple|oidc)\/callback$/;

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (
    (request.method === "GET" || request.method === "HEAD") &&
    (pathname === "/api/health" || pathname === "/api/health/ready")
  ) {
    return NextResponse.next();
  }
  const compactUrl = canonicalCanadianPlayerUrl(request.url);
  if (compactUrl && (request.method === "GET" || request.method === "HEAD"))
    return NextResponse.redirect(compactUrl, 308);
  const host = request.headers.get("host") ?? "";
  const singleplayer = isSingleplayer();

  // Singleplayer: one account, on the player's machine, nobody to log in as.
  // Mint the local player's session here rather than special-casing auth
  // downstream, so every route reads an ordinary logged-in session. Returns
  // early with the cookie attached; the retried request then flows through
  // the normal path below. See @/lib/singleplayer for the guards that stop
  // this running anywhere that serves more than one person.
  //
  // Host mode (singleplayer serving the LAN): only loopback remotes get the
  // fixed local session. A guest arriving over the network must register and
  // log in as themselves — minting them the host's session would hand every
  // guest the keys to the world. The request URL names the server address
  // the request targeted, so a loopback hostname means the host's own browser.
  const loopbackRemote = isLoopbackOrigin(request.nextUrl.origin);
  if (singleplayer && loopbackRemote) {
    // Offline mint path: strict shared JWT check only, no DB. A transient
    // verification failure re-mints rather than blocking the local player.
    let session = null;
    try {
      const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
      session = token ? await verifyAuthToken(token) : null;
    } catch {
      session = null;
    }
    const expected = singleplayerSessionClaims();
    // Loopback cookies cross ports, but each world signs with its own secret.
    // Also replace old admin claims when the current world is a player session.
    if (
      !session ||
      session.userId !== expected.userId ||
      session.role !== expected.role ||
      session.isAdmin !== expected.isAdmin
    ) {
      return await grantSingleplayerSession(request);
    }
  }

  // The local build has no account lifecycle. Keep old bookmarks to the
  // public auth pages inside the local launcher rather than showing a sign-in,
  // registration, or logout screen for the fixed local session. Loopback-only
  // like the mint above: LAN guests in host mode need the real auth pages.
  if (
    singleplayer &&
    loopbackRemote &&
    (pathname === "/login" || pathname === "/register" || pathname === "/logout")
  ) {
    return NextResponse.redirect(new URL("/profile", request.url));
  }

  // Canonical host is the apex domain. www duplicates every page (splits SEO
  // signals), so 301 it. The raw Railway host
  // is NOT redirected — deploy healthchecks hit /api/health on it — it gets an
  // X-Robots-Tag: noindex header on its passthrough response instead.
  //
  // NEVER redirect /api/* : a 301 downgrades POST/PATCH to a bodyless GET, so
  // any API client that targets www (e.g. the Discord ticket/suggestion intake
  // bot, whose GAME_API_URL points at www) silently loses every write. API
  // routes aren't indexed, so they don't need canonicalization — let them fall
  // through to the read-gate below and reach the route on whichever host.
  // Exception: OAuth callbacks are top-level GET navigations with no body, and
  // the link-flow binding cookie is host-only on the apex (set where Settings
  // lives). A provider whose registered return URL is on www (Discord) would
  // otherwise land where that cookie is invisible and every link attempt
  // fails as "session expired". Hop them to the apex before the route runs.
  if (
    host === "www.ahousedividedgame.com" &&
    request.method === "GET" &&
    OAUTH_CALLBACK_PATH.test(pathname)
  ) {
    const url = request.nextUrl.clone();
    url.protocol = "https:";
    url.host = "ahousedividedgame.com";
    url.port = "";
    return NextResponse.redirect(url, 307);
  }
  if (host === "www.ahousedividedgame.com" && !pathname.startsWith("/api/")) {
    const url = request.nextUrl.clone();
    url.protocol = "https:";
    url.host = "ahousedividedgame.com";
    url.port = "";
    return NextResponse.redirect(url, 301);
  }

  // Legacy page families that exist only to redirect. Answering the 307 here
  // instead of in the page means the request never runs the dynamic root
  // layout (auth + country registry + the whole i18n catalog) just to emit a
  // redirect. Page-load telemetry ranks both of these among the slowest
  // routes precisely because a two-hop navigation paid for a full server
  // render before the hop.
  // The admin and moderator panels were replaced by /control. Old bookmarks,
  // notification and support links keep working: tab/sub and the
  // standalone pages map to the same tool, other query params carry over.
  // Temporary (307) so a rollback does not leave browsers pinned to /control.
  const legacyPanel =
    pathname === "/admin" || pathname.startsWith("/admin/")
      ? "admin"
      : pathname === "/moderator" || pathname.startsWith("/moderator/")
        ? "moderator"
        : null;
  if (legacyPanel) {
    const target = legacyRedirect(legacyPanel, pathname, request.nextUrl.searchParams);
    return NextResponse.redirect(new URL(target, request.url));
  }

  // /corporations is a redirect-only legacy path. Answering it here turns the
  // old footer and guide links into a single hop to the market hub, instead of
  // rendering a page whose only job is to redirect through the
  // /stockmarket/[country] shim and pay for a second server render.
  if (pathname === "/corporations") {
    return NextResponse.redirect(new URL("/market?tab=stocks", request.url));
  }

  const stockMarketMatch = pathname.match(/^\/country\/([a-z]{2,3})\/stockmarket$/i);
  if (stockMarketMatch) {
    const search = Object.fromEntries(request.nextUrl.searchParams.entries());
    return NextResponse.redirect(
      new URL(legacyStockMarketRedirectUrl(stockMarketMatch[1], search), request.url)
    );
  }
  if (pathname === "/world/legacy") {
    const url = new URL("/contests", request.url);
    url.searchParams.set("view", "rankings");
    if (request.nextUrl.searchParams.get("scope") === "current") {
      url.searchParams.set("scope", "current");
    }
    if (request.nextUrl.searchParams.get("rankBy") === "netWorth") {
      url.searchParams.set("rankBy", "netWorth");
    }
    return NextResponse.redirect(url);
  }

  // Internal API routes get the read-gate, not the page maintenance/redirect
  // path. Returning here keeps maintenance HTML redirects from being served to
  // API clients (which expect JSON) once `/api/` is in the matcher. Runs
  // host-independently so the gate also covers the wiki subdomain.
  if (pathname.startsWith("/api/")) {
    return handleApiReadGate(request);
  }

  // Wiki subdomain rewrite: / → /wiki, /elections/123 → /wiki/elections/123.
  // Page routes only — /api/* is handled above. Already-correct /wiki paths and
  // well-known root files pass through untouched (with header injection so the
  // wiki server components still see x-pathname).
  if (host === "wiki.ahousedividedgame.com" || host.startsWith("wiki.")) {
    // host.startsWith("wiki.") covers wiki.localhost for local dev and any staging subdomain
    if (pathname.startsWith("/wiki") || WIKI_PASSTHROUGH_PATHS.has(pathname)) {
      // Dynamic /wiki/* hrefs intentionally retain the prefix so they resolve
      // on both ahousedividedgame.com/wiki/* and this subdomain.
      return withAcquisitionCookie(request, withRailwayNoindex(passthrough(request), host), host);
    }
    const url = request.nextUrl.clone();
    url.pathname = `/wiki${pathname === "/" ? "" : pathname}`;
    return withAcquisitionCookie(request, NextResponse.rewrite(url), host);
  }

  // Character-creation gate: a logged-in player with no active character is
  // pushed to /create-character on every gated page. The DB-backed truth lives
  // in the `ahd-needs-character` hint cookie, which /api/auth/me keeps fresh on
  // every page load (so reset/retired/game-event character loss self-heals).
  // This is a UX redirect only — real data access stays guarded per route.
  const hasAuth = request.cookies.has(AUTH_COOKIE_NAME);
  const needsCharacter = request.cookies.get(CHARACTER_GATE_COOKIE)?.value === "1";
  if (hasAuth && needsCharacter && isCharacterGatedPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/create-character";
    url.search = "";
    return NextResponse.redirect(url);
  }

  // Maintenance enforcement runs in the proxy (not just the root layout)
  // because `redirect()` from a layout is not honored for RSC navigation
  // requests in Next.js 16 — the layout runs, redirect is called, but the
  // response still returns the page content as a 200 RSC payload. Gating in
  // the proxy intercepts both hard loads and RSC requests.
  if (!singleplayer && !isMaintenanceBypassPath(pathname)) {
    // Fail-open if the maintenance lookup throws (e.g. transient DB blip):
    // a 500 from the proxy would take down every page hit, which is worse
    // than briefly letting a request through.
    //
    // Only "full" redirects every page. "Partial" leaves pages reachable —
    // registration/character-creation are blocked at the mutation routes
    // instead (see POST /api/auth/register, /api/auth/character).
    let maintenanceMode: "off" | "partial" | "full" = "off";
    try {
      const maintenance = await getCachedMaintenanceStatus();
      maintenanceMode = maintenance.mode;
    } catch (err) {
      logger.warn("proxy", "Maintenance lookup failed. Allowing request.", { error: err });
    }
    if (maintenanceMode === "full") {
      // Staff bypass reflects the current account record, not stale token
      // claims. A dependency failure fails closed with 503 and never
      // clears cookies.
      let isAdmin = false;
      try {
        isAdmin = await requestIsAdmin(request);
      } catch {
        logger.warn("proxy", "Maintenance gate session lookup failed. Denying request.");
        return errorResponse(503, "Authentication service unavailable. Try again.", {
          headers: { "Cache-Control": "private, no-store" },
        });
      }
      if (!isAdmin) {
        const response = NextResponse.redirect(new URL("/maintenance", request.url));
        response.headers.set("Cache-Control", "private, no-store");
        return response;
      }
    }
  }

  // The signed-out home page is served as static HTML by an internal route
  // handler. The rewrite is the exact anonymous browser visit the light shell
  // already selects, evaluated after the maintenance gate above.
  const userAgent = request.headers.get("user-agent") ?? "";
  if (
    shouldServeStaticLanding({
      pathname,
      method: request.method,
      hasSessionCookie: hasAuth,
      singleplayer,
      isWikiSubdomain: host === "wiki.ahousedividedgame.com" || host.startsWith("wiki."),
      isNativeApp: isInAppWebViewUserAgent(userAgent),
      isClientShell: isClientShellUserAgent(userAgent),
      isStoreApp: isStoreAppUserAgent(userAgent),
    })
  ) {
    const url = request.nextUrl.clone();
    url.pathname = "/landing-static";
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-pathname", pathname);
    requestHeaders.set("x-search", request.nextUrl.search);
    const rewritten = NextResponse.rewrite(url, { request: { headers: requestHeaders } });
    return withAcquisitionCookie(request, withRailwayNoindex(rewritten, host), host);
  }

  const response = withRailwayNoindex(passthrough(request), host);
  return singleplayer ? response : withAcquisitionCookie(request, response, host);
}

/**
 * Issue the local player's session cookie and re-run the request with it.
 *
 * The cookie is set on the forwarded request headers as well as the response
 * so the very first request already carries a session, rather than bouncing
 * the player through an unauthenticated render.
 */
async function grantSingleplayerSession(request: NextRequest): Promise<NextResponse> {
  const secret = authConfig.authSecret();
  if (!secret) {
    throw new Error("SINGLEPLAYER is set but AUTH_SECRET is missing; cannot mint a local session.");
  }

  const token = await new SignJWT(singleplayerSessionClaims())
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("10y")
    .sign(new TextEncoder().encode(secret));

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-pathname", request.nextUrl.pathname);
  requestHeaders.set("x-search", request.nextUrl.search);
  const existing = (requestHeaders.get("cookie") ?? "")
    .split(";")
    .filter((part) => part.trim() && part.trim().split("=")[0] !== AUTH_COOKIE_NAME)
    .join(";");
  requestHeaders.set(
    "cookie",
    existing ? `${existing}; ${AUTH_COOKIE_NAME}=${token}` : `${AUTH_COOKIE_NAME}=${token}`
  );

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.cookies.set(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    // Loopback is not a secure origin in the browser's eyes; a Secure cookie
    // over plain http would be dropped and the player would never get a session.
    secure: false,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 365 * 10,
  });
  return response;
}

export const config = {
  matcher: [
    // `.json` is excluded alongside the image formats because /public ships the
    // map region shards (germany-regions.json, ru-regions.json, the union
    // republics) and the landing globe fetches them from a PUBLIC page. Without
    // this they go through the maintenance gate, get a 307 to /maintenance, and
    // resolve as HTML — so `response.json()` throws, the globe's catch swallows
    // it, and Germany silently renders undivided while the page around it looks
    // perfectly fine. Static geometry has no game state in it and nothing to
    // seal.
    "/((?!api/|_next/static|_next/image|monitoring|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|json|js|css|woff2)$).*)",
    // Internal API routes — the read-gate above runs only when public viewing
    // mode is off, so this is a no-op pass-through during normal operation.
    "/api/:path*",
  ],
};
