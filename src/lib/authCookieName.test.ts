import { describe, it, expect } from "vitest";
import { computeAuthCookieName } from "./authCookieName";

// Prevents the cross-environment cookie collision that caused users on
// sandbox + live in the same browser to log each other out: both used
// `auth-token` on `.ahousedividedgame.com`, overwriting each other every
// request. Env-prefixed names live side-by-side in the browser.

describe("computeAuthCookieName", () => {
  it("uses RAILWAY_SERVICE_NAME (slugified) when set", () => {
    expect(computeAuthCookieName({ RAILWAY_SERVICE_NAME: "Sandbox Staging" })).toBe(
      "auth-token-sandbox-staging"
    );
    expect(computeAuthCookieName({ RAILWAY_SERVICE_NAME: "Main Site" })).toBe(
      "auth-token-main-site"
    );
  });

  it("falls back to RAILWAY_ENVIRONMENT_NAME when service name is absent", () => {
    expect(computeAuthCookieName({ RAILWAY_ENVIRONMENT_NAME: "production" })).toBe(
      "auth-token-production"
    );
  });

  it("returns auth-token-local when no Railway env vars are present", () => {
    expect(computeAuthCookieName({})).toBe("auth-token-local");
  });

  it("strips non-alphanumeric punctuation and collapses runs", () => {
    expect(computeAuthCookieName({ RAILWAY_SERVICE_NAME: "weird/!@name__here" })).toBe(
      "auth-token-weird-name-here"
    );
  });

  it("trims leading and trailing dashes after slugification", () => {
    expect(computeAuthCookieName({ RAILWAY_SERVICE_NAME: "---env---" })).toBe("auth-token-env");
  });

  it("preserves the production cookie across legacy, explicit and provider-free configurations", () => {
    const production = {
      NODE_ENV: "production",
      NEXT_PUBLIC_BASE_URL: "https://www.ahousedividedgame.com",
    };
    const fixtures = [
      {
        ...production,
        RAILWAY_SERVICE_NAME: "ahd-production",
        RAILWAY_ENVIRONMENT_NAME: "production",
      },
      { ...production, AHD_SERVICE_NAME: "ahd-production" },
      { ...production, AHD_AUTH_COOKIE_TAG: "AHD Production", AHD_SERVICE_NAME: "web" },
      { NODE_ENV: "production", AHD_DEPLOYMENT_ENVIRONMENT: "production" },
      production,
      { ...production, NEXT_PUBLIC_BASE_URL: "https://ahousedividedgame.com" },
    ];
    expect(fixtures.map((env) => computeAuthCookieName(env))).toEqual(
      fixtures.map(() => "auth-token-ahd-production")
    );
  });

  it("keeps explicitly configured sandbox cookies isolated from production", () => {
    expect(
      computeAuthCookieName({
        NODE_ENV: "production",
        NEXT_PUBLIC_BASE_URL: "https://www.ahousedividedgame.com",
        RAILWAY_SERVICE_NAME: "ahd-production",
        AHD_AUTH_COOKIE_TAG: "sandbox-staging",
      })
    ).toBe("auth-token-sandbox-staging");
    expect(
      computeAuthCookieName({
        NODE_ENV: "production",
        NEXT_PUBLIC_BASE_URL: "https://sandbox.ahousedividedgame.com",
        RAILWAY_SERVICE_NAME: "Sandbox Staging",
      })
    ).toBe("auth-token-sandbox-staging");
    expect(
      computeAuthCookieName({
        NODE_ENV: "production",
        AHD_DEPLOYMENT_ENVIRONMENT: "sandbox-staging",
      })
    ).toBe("auth-token-sandbox-staging");
  });

  it("keeps unmarked production builds and offline play on the local cookie", () => {
    expect(computeAuthCookieName({ NODE_ENV: "production" })).toBe("auth-token-local");
    expect(
      computeAuthCookieName({
        NODE_ENV: "production",
        SINGLEPLAYER: "1",
        NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
      })
    ).toBe("auth-token-local");
  });
});
