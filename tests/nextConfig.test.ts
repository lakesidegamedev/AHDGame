import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";

const originalSentryRelease = process.env.SENTRY_RELEASE;
const originalPublicSentryRelease = process.env.NEXT_PUBLIC_SENTRY_RELEASE;
const originalPublicSentryEnvironment = process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT;

const restoreEnv = (name: string, value: string | undefined): void => {
  if (value === undefined) {
    delete process.env[name];
    return;
  }

  process.env[name] = value;
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();

  restoreEnv("SENTRY_RELEASE", originalSentryRelease);
  restoreEnv("NEXT_PUBLIC_SENTRY_RELEASE", originalPublicSentryRelease);
  restoreEnv("NEXT_PUBLIC_SENTRY_ENVIRONMENT", originalPublicSentryEnvironment);
});

describe("next.config Sentry build setup", () => {
  const configureProductionBuild = (authToken: string | undefined): void => {
    vi.stubEnv("AHD_DEPLOYMENT_ENVIRONMENT", "production");
    vi.stubEnv("BUILD_GIT_COMMIT_SHA", "0123456789abcdef0123456789abcdef01234567");
    vi.stubEnv("RAILWAY_GIT_COMMIT_SHA", undefined);

    if (authToken === undefined) {
      vi.stubEnv("SENTRY_AUTH_TOKEN", "restore-after-delete");
      delete process.env.SENTRY_AUTH_TOKEN;
      return;
    }

    vi.stubEnv("SENTRY_AUTH_TOKEN", authToken);
  };

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["whitespace-only", " \t "],
  ])("allows a production build with a %s source-map token", async (_label, token) => {
    vi.resetModules();
    configureProductionBuild(token);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(import("../next.config")).resolves.toHaveProperty("default");

    expect(warn).toHaveBeenCalledWith(
      "[sentry] SENTRY_AUTH_TOKEN is not set; continuing without source-map upload."
    );
  });

  it("keeps source-map upload enabled when the token is present", async () => {
    vi.resetModules();
    configureProductionBuild("  test-sentry-token  ");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(import("../next.config")).resolves.toHaveProperty("default");

    expect(process.env.SENTRY_AUTH_TOKEN).toBe("test-sentry-token");
    expect(warn).not.toHaveBeenCalledWith(
      "[sentry] SENTRY_AUTH_TOKEN is not set; continuing without source-map upload."
    );
  });

  it("prefers the configured build SHA when a legacy value is also present", async () => {
    vi.resetModules();
    configureProductionBuild(undefined);
    vi.stubEnv("RAILWAY_GIT_COMMIT_SHA", "abcdef0");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await import("../next.config");
    expect(process.env.SENTRY_RELEASE).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("deprecated");
  });

  it("uses and warns about the legacy SHA when no build SHA is configured", async () => {
    vi.resetModules();
    configureProductionBuild(undefined);
    vi.stubEnv("BUILD_GIT_COMMIT_SHA", undefined);
    vi.stubEnv("RAILWAY_GIT_COMMIT_SHA", "abcdef0");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await import("../next.config");
    expect(process.env.SENTRY_RELEASE).toBe("abcdef0");
    expect(warn).toHaveBeenCalledWith(
      "[build] RAILWAY_GIT_COMMIT_SHA is deprecated. Use BUILD_GIT_COMMIT_SHA."
    );
  });
  it("falls back to the local Git revision when neither build SHA is configured", async () => {
    vi.resetModules();
    configureProductionBuild(undefined);
    vi.stubEnv("BUILD_GIT_COMMIT_SHA", undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await import("../next.config");
    const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    expect(process.env.SENTRY_RELEASE).toBe(revision);
  });
});
