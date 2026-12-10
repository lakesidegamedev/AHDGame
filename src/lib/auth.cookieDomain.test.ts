import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  cookies: vi.fn(),
  headers: vi.fn(),
}));

describe("getSessionCookieOptions — Lakeside SSO cookie Domain", () => {
  beforeEach(() => {
    vi.stubEnv("AHD_DEPLOYMENT_ENVIRONMENT", undefined);
    vi.stubEnv("RAILWAY_ENVIRONMENT_NAME", undefined);
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", undefined);
    vi.stubEnv("SINGLEPLAYER", undefined);
  });

  afterEach(() => vi.unstubAllEnvs());

  async function cookieDomain(headerGet: (name: string) => string | null) {
    const { headers } = await import("next/headers");
    vi.mocked(headers).mockResolvedValue({ get: headerGet } as never);
    const { getSessionCookieOptions } = await import("./auth/sessionCookie");
    const opts = await getSessionCookieOptions();
    return opts.domain;
  }

  it("uses Host apex even when X-Forwarded-Host is a Railway hostname", async () => {
    expect(
      await cookieDomain((name) => {
        if (name === "host") return "ahousedividedgame.com";
        if (name === "x-forwarded-host") return "a-house-divided-production.up.railway.app";
        return null;
      })
    ).toBe(".ahousedividedgame.com");
  });

  it("scans X-Forwarded-Host list when Railway host is listed first", async () => {
    expect(
      await cookieDomain((name) => {
        if (name === "host") return "a-house-divided-production.up.railway.app";
        if (name === "x-forwarded-host") {
          return "a-house-divided-production.up.railway.app, ahousedividedgame.com";
        }
        return null;
      })
    ).toBe(".ahousedividedgame.com");
  });

  it.each(["AHD_DEPLOYMENT_ENVIRONMENT", "RAILWAY_ENVIRONMENT_NAME", "VERCEL_ENV"])(
    "preserves the parent domain for deployments identified by %s",
    async (key) => {
      vi.stubEnv(key, "production");
      expect(await cookieDomain(() => "origin.example.test")).toBe(".ahousedividedgame.com");
    }
  );

  it("sets the production cookie attributes from the canonical base URL without provider variables", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "https://www.ahousedividedgame.com");
    await cookieDomain(() => null);
    const { getSessionCookieOptions } = await import("./auth/sessionCookie");

    expect(await getSessionCookieOptions()).toEqual({
      domain: ".ahousedividedgame.com",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      maxAge: 604800,
      path: "/",
    });
    expect(await getSessionCookieOptions({ maxAge: 0 })).toEqual({
      ...(await getSessionCookieOptions()),
      maxAge: 0,
    });
  });

  it("makes local singleplayer cookies host-only and usable over HTTP", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SINGLEPLAYER", "1");
    vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1:27117/local");
    const { getSessionCookieOptions } = await import("./auth/sessionCookie");
    expect(await getSessionCookieOptions()).toEqual({
      secure: false,
      httpOnly: true,
      sameSite: "lax",
      maxAge: 604800,
      path: "/",
    });
  });
});
