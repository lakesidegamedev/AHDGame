import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

// proxy() consults the DB for maintenance / public-viewing state. Stub those to
// safe defaults so we can exercise the pure routing behaviors (redirects,
// rewrites, header injection) that this test is about.
const mockMaintenanceStatus = vi.hoisted(() =>
  vi.fn(async (): Promise<{ mode: "off" | "partial" | "full"; enabled: boolean }> => ({
    mode: "off",
    enabled: false,
  }))
);
vi.mock("@/lib/maintenanceStatus", () => ({
  getCachedMaintenanceStatus: mockMaintenanceStatus,
  isMaintenanceBypassPath: () => false,
}));
vi.mock("@/lib/publicViewing", () => ({
  getCachedPublicViewingMode: vi.fn(async () => true),
  isPublicApiReadBypassPath: () => false,
}));
vi.mock("@/lib/auth/characterGate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/characterGate")>();
  // Force every page path to be "character-gated" so the gate branch is testable.
  return { ...actual, isCharacterGatedPath: () => true };
});

import { NextRequest } from "next/server";
import { getCachedPublicViewingMode } from "@/lib/publicViewing";
import { SignJWT, jwtVerify } from "jose";
import { singleplayerSessionClaims } from "@/lib/singleplayer";
import { proxy, config } from "./proxy";
import { AUTH_COOKIE_NAME } from "@/lib/authCookieName";
import { CHARACTER_GATE_COOKIE } from "@/lib/auth/characterGate";

afterEach(() => vi.unstubAllEnvs());

function makeRequest(
  urlStr: string,
  opts: {
    host?: string;
    cookies?: Record<string, string>;
    userAgent?: string;
    operatorToken?: string;
  } = {}
): NextRequest {
  const headers = new Headers();
  if (opts.host) headers.set("host", opts.host);
  if (opts.userAgent) headers.set("user-agent", opts.userAgent);
  if (opts.operatorToken) headers.set("x-ahd-singleplayer-operator", opts.operatorToken);
  const req = new NextRequest(new URL(urlStr), { headers });
  for (const [k, v] of Object.entries(opts.cookies ?? {})) req.cookies.set(k, v);
  return req;
}

function expectPrivateAuthResponse(response: Response) {
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
}

describe("proxy() — behaviors preserved from the deleted root middleware.ts", () => {
  it.each(["ahousedividedgame.com", "www.ahousedividedgame.com"])(
    "serves the public Apple association directly on %s even during maintenance",
    async (host) => {
      mockMaintenanceStatus.mockResolvedValueOnce({ mode: "full", enabled: true });
      try {
        const res = await proxy(
          makeRequest("https://" + host + "/.well-known/apple-app-site-association", { host })
        );
        expect(res.headers.get("location")).toBeNull();
        expect(res.headers.get("x-middleware-next")).toBe("1");
      } finally {
        mockMaintenanceStatus.mockReset();
      }
    }
  );

  it("301-redirects www → apex", async () => {
    const res = await proxy(
      makeRequest("https://www.ahousedividedgame.com/dashboard", {
        host: "www.ahousedividedgame.com",
      })
    );
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("https://ahousedividedgame.com/dashboard");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    // Visitors arriving through www keep the site they came from.
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });

  it("does NOT 301 a POST to www /api/* (301 would drop the body and break bot writes)", async () => {
    const req = new NextRequest(
      new URL("https://www.ahousedividedgame.com/api/discord-bot/tickets"),
      { method: "POST", headers: new Headers({ host: "www.ahousedividedgame.com" }) }
    );
    const res = await proxy(req);
    // Falls through to the API read-gate (not the canonical-host redirect), so
    // the POST reaches the route on www with its body intact.
    expect(res.status).not.toBe(301);
    expect(res.headers.get("location")).toBeNull();
  });

  it("hops a www OAuth callback GET to the apex, where the link-flow cookie lives", async () => {
    const res = await proxy(
      makeRequest("https://www.ahousedividedgame.com/api/auth/discord/callback?code=c&state=s", {
        host: "www.ahousedividedgame.com",
      })
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://ahousedividedgame.com/api/auth/discord/callback?code=c&state=s"
    );
    expectPrivateAuthResponse(res);
  });

  it("keeps the standalone OIDC callback on its configured cookie host", async () => {
    const url = "https://www.ahousedividedgame.com/api/auth/oidc/callback";
    vi.stubEnv("UNIFIED_OIDC_REDIRECT_URI", url);
    const res = await proxy(makeRequest(`${url}?code=c&state=s`, { host: new URL(url).host }));
    expect(res.headers.get("location")).toBeNull();
  });

  it("rewrites a wiki-subdomain page path under /wiki", async () => {
    const res = await proxy(
      makeRequest("https://wiki.ahousedividedgame.com/elections/123", {
        host: "wiki.ahousedividedgame.com",
      })
    );
    expect(res.headers.get("x-middleware-rewrite")).toContain("/wiki/elections/123");
  });

  it("passes wiki well-known root files through without rewriting", async () => {
    const res = await proxy(
      makeRequest("https://wiki.ahousedividedgame.com/robots.txt", {
        host: "wiki.ahousedividedgame.com",
      })
    );
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("redirects a logged-in character-less user to /create-character on gated pages", async () => {
    const res = await proxy(
      makeRequest("https://ahousedividedgame.com/profile", {
        host: "ahousedividedgame.com",
        cookies: { [AUTH_COOKIE_NAME]: "token", [CHARACTER_GATE_COOKIE]: "1" },
      })
    );
    expect(res.headers.get("location")).toContain("/create-character");
    expectPrivateAuthResponse(res);
  });

  it("does NOT redirect a user who already has a character", async () => {
    const res = await proxy(
      makeRequest("https://ahousedividedgame.com/profile", {
        host: "ahousedividedgame.com",
        cookies: { [AUTH_COOKIE_NAME]: "token" },
      })
    );
    expect(res.headers.get("location")).toBeNull();
  });

  it("does not stamp X-Robots-Tag on the canonical host", async () => {
    const res = await proxy(
      makeRequest("https://ahousedividedgame.com/profile", {
        host: "ahousedividedgame.com",
      })
    );
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });

  it("passes health probes without database-backed gates", async () => {
    vi.mocked(getCachedPublicViewingMode).mockClear();
    mockMaintenanceStatus.mockClear();
    for (const path of ["/api/health", "/api/health/ready"]) {
      const res = await proxy(makeRequest(`https://example.test${path}`));
      expect(res.status).toBe(200);
    }
    expect(getCachedPublicViewingMode).not.toHaveBeenCalled();
    expect(mockMaintenanceStatus).not.toHaveBeenCalled();
  });

  it("routes /api/* through the read-gate (no page redirect/rewrite)", async () => {
    const res = await proxy(
      makeRequest("https://ahousedividedgame.com/api/mail", {
        host: "ahousedividedgame.com",
      })
    );
    // public-viewing mocked on → read-gate allows through as a normal next()
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("stamps the real method on /api/* requests and overrides a client-supplied value", async () => {
    // Read-only staff are allowed through the admin guards on this header, so
    // a client must never be able to send its own.
    const req = new NextRequest(new URL("https://ahousedividedgame.com/api/admin/users"), {
      method: "POST",
      headers: new Headers({
        host: "ahousedividedgame.com",
        "x-ahd-request-method": "GET",
      }),
    });
    const res = await proxy(req);
    expect(res.headers.get("x-middleware-request-x-ahd-request-method")).toBe("POST");
  });
});

describe("proxy() — static landing rewrite", () => {
  const home = "https://ahousedividedgame.com/";
  const opts = { host: "ahousedividedgame.com" };

  it("rewrites the anonymous home page to the internal route and stamps the path", async () => {
    const res = await proxy(makeRequest(home, opts));
    expect(res.headers.get("x-middleware-rewrite")).toContain("/landing-static");
    expect(res.headers.get("x-middleware-request-x-pathname")).toBe("/");
  });

  it("keeps the query string for the page", async () => {
    const res = await proxy(makeRequest(`${home}?utm_source=x`, opts));
    expect(res.headers.get("x-middleware-rewrite")).toContain("/landing-static?utm_source=x");
  });

  it("does not rewrite a visitor with a session cookie", async () => {
    const res = await proxy(makeRequest(home, { ...opts, cookies: { [AUTH_COOKIE_NAME]: "t" } }));
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("does not rewrite an app webview or other paths", async () => {
    const app = await proxy(
      makeRequest(home, { ...opts, userAgent: "Mozilla/5.0 AHDClient-Desktop/1.0" })
    );
    const other = await proxy(makeRequest("https://ahousedividedgame.com/login", opts));
    expect(other.headers.get("x-middleware-rewrite")).toBeNull();
    expect(app.headers.get("x-middleware-rewrite") ?? "").not.toContain("/landing-static");
  });

  it("does not rewrite the wiki subdomain home page to the landing page", async () => {
    const res = await proxy(
      makeRequest("https://wiki.ahousedividedgame.com/", { host: "wiki.ahousedividedgame.com" })
    );
    expect(res.headers.get("x-middleware-rewrite")).not.toContain("/landing-static");
  });

  it("is still behind the maintenance gate", async () => {
    mockMaintenanceStatus.mockResolvedValueOnce({ mode: "full", enabled: true });
    const res = await proxy(makeRequest(home, opts));
    expect(res.headers.get("location")).toContain("/maintenance");
  });
});

describe("proxy() — retired admin and moderator panel URLs", () => {
  const redirectOf = async (path: string) => {
    const res = await proxy(
      makeRequest(`https://ahousedividedgame.com${path}`, { host: "ahousedividedgame.com" })
    );
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    return location.pathname + location.search;
  };

  it("redirects the panel roots to the control panel", async () => {
    expect(await redirectOf("/admin")).toBe("/control");
    expect(await redirectOf("/moderator")).toBe("/control");
  });

  it("keeps deep links and carries other params over", async () => {
    expect(await redirectOf("/admin?tab=players&sub=users")).toBe("/control/players/users");
    expect(await redirectOf("/admin?tab=support&sub=suggestions&issue=9")).toBe(
      "/control/support/suggestions?issue=9"
    );
    expect(await redirectOf("/moderator?tab=content&sub=wiki-review")).toBe(
      "/control/community/wiki-review"
    );
  });

  it("maps the standalone pages", async () => {
    expect(await redirectOf("/admin/tasks")).toBe("/control/overview/tasks");
    expect(await redirectOf("/admin/country/CN/regime")).toBe("/control/world/regime/CN");
    expect(await redirectOf("/moderator/mail-reports/abc")).toBe(
      "/control/support/mail-reports/abc"
    );
  });

  it("does not touch the singleplayer admin page or look-alike paths", async () => {
    for (const path of ["/singleplayer/admin", "/administration", "/moderators"]) {
      const res = await proxy(
        makeRequest(`https://ahousedividedgame.com${path}`, { host: "ahousedividedgame.com" })
      );
      expect(res.headers.get("location")).toBeNull();
    }
  });
});

describe("proxy() — legacy /corporations link", () => {
  const redirectOf = async (path: string) => {
    const res = await proxy(
      makeRequest(`https://ahousedividedgame.com${path}`, { host: "ahousedividedgame.com" })
    );
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    return location.pathname + location.search;
  };

  it("sends the old corporations page straight to the market hub stocks tab", async () => {
    expect(await redirectOf("/corporations")).toBe("/market?tab=stocks");
  });

  it("leaves look-alike paths to the router", async () => {
    for (const path of ["/corporation", "/corporations/extra"]) {
      const res = await proxy(
        makeRequest(`https://ahousedividedgame.com${path}`, { host: "ahousedividedgame.com" })
      );
      expect(res.headers.get("location")).toBeNull();
    }
  });
});

describe("proxy() legacy /dashboard and /stockmarket/:country redirects", () => {
  it("redirects /dashboard directly to /profile", async () => {
    const res = await proxy(
      makeRequest("https://ahousedividedgame.com/dashboard", {
        host: "ahousedividedgame.com",
      })
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://ahousedividedgame.com/profile");
  });

  it("redirects /stockmarket/:country to the market hub while leaving fund subroutes alone", async () => {
    const res = await proxy(
      makeRequest("https://ahousedividedgame.com/stockmarket/us?tab=bonds", {
        host: "ahousedividedgame.com",
      })
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://ahousedividedgame.com/market?tab=bonds&exchange=US"
    );

    const fundRes = await proxy(
      makeRequest("https://ahousedividedgame.com/stockmarket/us/fund/123", {
        host: "ahousedividedgame.com",
      })
    );
    expect(fundRes.headers.get("location")).toBeNull();
  });
});

describe("proxy() — tri-state maintenance gating", () => {
  it("redirects a non-admin to /maintenance when mode is 'full'", async () => {
    mockMaintenanceStatus.mockResolvedValueOnce({ mode: "full", enabled: true });
    const res = await proxy(
      makeRequest("https://ahousedividedgame.com/profile", {
        host: "ahousedividedgame.com",
      })
    );
    expect(res.headers.get("location")).toContain("/maintenance");
  });

  it("does NOT redirect when mode is 'partial' — pages stay reachable", async () => {
    mockMaintenanceStatus.mockResolvedValueOnce({ mode: "partial", enabled: true });
    const res = await proxy(
      makeRequest("https://ahousedividedgame.com/profile", {
        host: "ahousedividedgame.com",
      })
    );
    expect(res.headers.get("location")).toBeNull();
  });

  it("does NOT redirect when mode is 'off'", async () => {
    mockMaintenanceStatus.mockResolvedValueOnce({ mode: "off", enabled: false });
    const res = await proxy(
      makeRequest("https://ahousedividedgame.com/profile", {
        host: "ahousedividedgame.com",
      })
    );
    expect(res.headers.get("location")).toBeNull();
  });

  it("keeps character creation reachable despite inherited hosted maintenance", async () => {
    vi.stubEnv("SINGLEPLAYER", "1");
    vi.stubEnv("AUTH_SECRET", "local-world-test-secret");
    vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1:27099/ahd-singleplayer");
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "http://127.0.0.1:3111");
    mockMaintenanceStatus.mockResolvedValueOnce({ mode: "full", enabled: true });
    const res = await proxy(
      makeRequest("http://127.0.0.1:3111/create-character", {
        host: "127.0.0.1:3111",
        cookies: { [AUTH_COOKIE_NAME]: "local-player-token" },
      })
    );
    expect(res.headers.get("location")).toBeNull();
  });

  it("keeps the limited singleplayer controls reachable while sealed", async () => {
    vi.stubEnv("SINGLEPLAYER", "1");
    vi.stubEnv("AUTH_SECRET", "local-world-test-secret");
    vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1:27099/ahd-singleplayer");
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "http://127.0.0.1:3111");
    mockMaintenanceStatus.mockResolvedValueOnce({ mode: "full", enabled: true });
    const res = await proxy(
      makeRequest("http://127.0.0.1:3111/singleplayer/admin", {
        host: "127.0.0.1:3111",
        cookies: { [AUTH_COOKIE_NAME]: "local-player-token" },
      })
    );
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("static region shards stay outside the maintenance gate", () => {
  // The proxy matcher decides what even reaches `proxy()`. A regex that lets a
  // .json through means the landing globe fetches HTML during a seal, so the
  // Germany split (and the union republics) silently vanish while the page
  // around them looks fine.
  const matcher = config.matcher[0];
  const matches = (pathname: string) => new RegExp(`^${matcher}$`).test(pathname);

  it("excludes the public map region shards", () => {
    for (const shard of [
      "/germany-regions.json",
      "/dd-regions.json",
      "/ru-regions.json",
      "/ua-regions.json",
      "/blr-regions.json",
      "/bal-regions.json",
      "/ir-regions.json",
      "/kr-regions.json",
      "/mx-regions.json",
      "/tw-regions.json",
    ]) {
      expect(matches(shard), `${shard} must bypass the proxy`).toBe(false);
    }
  });

  it("serves Android's Digital Asset Links file untouched", () => {
    // The AHDClient Android app verifies its Discord sign-in return link
    // against this file; a maintenance redirect would break app sign-in.
    expect(matches("/.well-known/assetlinks.json")).toBe(false);
  });

  it("still gates ordinary pages", () => {
    for (const page of ["/dashboard", "/world", "/country/us"]) {
      expect(matches(page), `${page} must stay gated`).toBe(true);
    }
  });
});

describe("local sessions across worlds", () => {
  it.each(["another world", "legacy admin"])(
    "replaces a cookie from %s in the forwarded request",
    async (kind) => {
      vi.stubEnv("SINGLEPLAYER", "1");
      vi.stubEnv("SINGLEPLAYER_ADMIN", "0");
      vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1:27099/ahd-singleplayer");
      vi.stubEnv("NEXT_PUBLIC_BASE_URL", "http://127.0.0.1:3111");
      vi.stubEnv("AUTH_SECRET", "local-world-test-secret");
      const claims = singleplayerSessionClaims();
      const old = await new SignJWT(
        kind === "legacy admin" ? { ...claims, isAdmin: true, role: "admin" } : claims
      )
        .setProtectedHeader({ alg: "HS256" })
        .setExpirationTime("1h")
        .sign(
          new TextEncoder().encode(
            kind === "another world" ? "old-world-secret" : "local-world-test-secret"
          )
        );
      const response = await proxy(
        makeRequest("http://127.0.0.1:3111/create-character", {
          host: "127.0.0.1:3111",
          cookies: { [AUTH_COOKIE_NAME]: old, preference: "kept" },
        })
      );
      const forwarded = response.headers.get("x-middleware-request-cookie") ?? "";
      const refreshed = new NextRequest("http://127.0.0.1:3111", { headers: { cookie: forwarded } })
        .cookies;
      expect(refreshed.get("preference")?.value).toBe("kept");
      expect(refreshed.get(AUTH_COOKIE_NAME)?.value).not.toBe(old);
      const { payload } = await jwtVerify(
        refreshed.get(AUTH_COOKIE_NAME)!.value,
        new TextEncoder().encode("local-world-test-secret")
      );
      expect(payload).toMatchObject({ userId: claims.userId, isAdmin: false, role: "player" });
      expect(response.cookies.get(AUTH_COOKIE_NAME)?.value).toBe(
        refreshed.get(AUTH_COOKIE_NAME)?.value
      );
    }
  );
});

describe("proxy singleplayer host mode", () => {
  const operatorToken = "test-operator-credential";
  function stubSingleplayer() {
    vi.stubEnv("SINGLEPLAYER", "1");
    vi.stubEnv("AUTH_SECRET", "local-world-test-secret");
    vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1:27099/ahd-singleplayer");
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "http://127.0.0.1:3111");
    vi.stubEnv("SINGLEPLAYER_HOST", "1");
    vi.stubEnv("SINGLEPLAYER_OPERATOR_TOKEN", operatorToken);
  }

  it("mints the fixed local session for a request admitted by the launcher", async () => {
    stubSingleplayer();
    const res = await proxy(
      makeRequest("http://127.0.0.1:3111/", { host: "127.0.0.1:3111", operatorToken })
    );
    expect(res.cookies.get(AUTH_COOKIE_NAME)?.value).toBeTruthy();
    expect(res.headers.has("x-middleware-request-x-ahd-singleplayer-operator")).toBe(false);
    expectPrivateAuthResponse(res);
  });

  it.each(["192.168.1.10:3111", "127.0.0.1:3111"])(
    "keeps registration reachable without minting a session for unadmitted requests to %s",
    async (host) => {
      stubSingleplayer();
      const res = await proxy(makeRequest(`http://${host}/register`, { host }));
      expect(res.cookies.get(AUTH_COOKIE_NAME)).toBeUndefined();
      expect(res.headers.get("location")).toBeNull();
    }
  );

  it("denies a fixed-player cookie without the launcher credential", async () => {
    stubSingleplayer();
    const fixedSession = await new SignJWT(singleplayerSessionClaims())
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("local-world-test-secret"));
    const res = await proxy(
      makeRequest("http://192.168.1.10:3111/api/auth/me", {
        host: "192.168.1.10:3111",
        cookies: { [AUTH_COOKIE_NAME]: fixedSession },
      })
    );
    expect(res.status).toBe(403);
    expect(res.cookies.get(AUTH_COOKIE_NAME)?.maxAge).toBe(0);
    expectPrivateAuthResponse(res);
  });

  it("preserves an ordinary guest session", async () => {
    stubSingleplayer();
    const guestSession = await new SignJWT({
      ...singleplayerSessionClaims(),
      userId: "67af1607e8911bcd3744e0a5",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("local-world-test-secret"));
    const res = await proxy(
      makeRequest("http://192.168.1.10:3111/profile", {
        host: "192.168.1.10:3111",
        cookies: { [AUTH_COOKIE_NAME]: guestSession },
      })
    );
    expect(res.status).toBe(200);
    expect(res.cookies.get(AUTH_COOKIE_NAME)).toBeUndefined();
    expect(res.headers.get("x-middleware-request-cookie")).toContain(guestSession);
  });

  it("redirects operator bookmarks away from the guest auth pages", async () => {
    stubSingleplayer();
    const res = await proxy(
      makeRequest("http://127.0.0.1:3111/register", {
        host: "127.0.0.1:3111",
        operatorToken,
      })
    );
    expect(res.headers.get("location")).toContain("/profile");
    expectPrivateAuthResponse(res);
  });
});

describe("proxy() acquisition cookie", () => {
  beforeEach(() => {
    mockMaintenanceStatus.mockReset();
    mockMaintenanceStatus.mockResolvedValue({ mode: "off", enabled: false });
  });

  const visit = (url: string, referer: string | null, cookies: Record<string, string> = {}) => {
    const headers = new Headers({ host: new URL(url).host });
    if (referer) headers.set("referer", referer);
    const req = new NextRequest(new URL(url), { headers });
    for (const [k, v] of Object.entries(cookies)) req.cookies.set(k, v);
    return proxy(req);
  };

  it("records a logged-out visitor's external source, shared with the wiki subdomain", async () => {
    const res = await visit(
      "https://ahousedividedgame.com/?utm_source=reddit",
      "https://old.reddit.com/r/x/comments/y/"
    );
    const cookie = res.cookies.get("__ahd_src");
    expect(cookie?.value).toContain("r=reddit.com");
    expect(cookie?.value).toContain("s=reddit");
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.domain).toBe("ahousedividedgame.com");
  });

  it("never overwrites an existing source or tags a signed-in request", async () => {
    const existing = await visit("https://ahousedividedgame.com/", "https://www.google.com/", {
      __ahd_src: "r=reddit.com&l=home&t=1",
    });
    expect(existing.cookies.get("__ahd_src")).toBeUndefined();
    const signedIn = await visit("https://ahousedividedgame.com/", "https://www.google.com/", {
      [AUTH_COOKIE_NAME]: "token",
    });
    expect(signedIn.cookies.get("__ahd_src")).toBeUndefined();
  });

  it("does nothing for an internal, untagged visit", async () => {
    const res = await visit("https://ahousedividedgame.com/", "https://ahousedividedgame.com/wiki");
    expect(res.cookies.get("__ahd_src")).toBeUndefined();
  });
});

it("redirects a Canadian legacy region link to its compact public URL with its query intact", async () => {
  const response = await proxy(
    makeRequest("http://localhost:3000/country/ca/region/CA_NT/office?tab=budget")
  );
  expect(response.status).toBe(308);
  expect(response.headers.get("location")).toBe(
    "http://localhost:3000/country/ca/region/NT/office?tab=budget"
  );
});
