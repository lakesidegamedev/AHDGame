import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { alertOps } from "@/lib/observability/alertOps";
import { logger } from "@/lib/observability/logger";
import { runStartupPreflight } from "./preflight";

vi.mock("@/lib/observability/alertOps", () => ({ alertOps: vi.fn() }));
vi.mock("@/lib/observability/logger", () => ({
  logger: { fatal: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

const configured = {
  NODE_ENV: "production",
  MONGODB_URI: "test-uri",
  AUTH_SECRET: "test-only-signing-secret",
  CRON_OWNER: "worker",
  TURNSTILE_SECRET_KEY: "test-secret",
  CLOUDFLARE_R2_ACCOUNT_ID: "test-account",
  CLOUDFLARE_R2_ACCESS_KEY_ID: "test-key",
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: "test-secret",
  CLOUDFLARE_R2_BUCKET_NAME: "test-bucket",
  CLOUDFLARE_R2_PUBLIC_URL: "https://cdn.example.test",
  EMAIL_FROM: "test@example.test",
  SMTP_HOST: "smtp.example.test",
  RETENTION_ENABLED: "1",
  SENTRY_DSN: "test-dsn",
  DISCORD_ALERT_WEBHOOK_URL: "https://alerts.example.test",
} as const;

beforeEach(() => vi.clearAllMocks());

describe("production startup preflight", () => {
  it.each(["AUTH_SECRET", "MONGODB_URI", "CRON_OWNER"] as const)("throws for missing %s", (key) => {
    expect(() => runStartupPreflight({ ...configured, [key]: undefined })).toThrow(key);
    expect(logger.fatal).toHaveBeenCalledOnce();
  });

  it.each([{ AUTH_SECRET: "short" }, { CRON_OWNER: " worker " }, { CRON_OWNER: "worker,web" }])(
    "rejects malformed fatal requirements",
    (invalid) => {
      expect(() => runStartupPreflight({ ...configured, ...invalid })).toThrow();
    }
  );

  it.each(["none", "web", "worker"])(
    "supports MONGO_URL and explicit cron owner %s",
    (CRON_OWNER) => {
      expect(() =>
        runStartupPreflight({ ...configured, MONGODB_URI: "", MONGO_URL: "test-alias", CRON_OWNER })
      ).not.toThrow();
      expect(logger.error).not.toHaveBeenCalled();
      expect(alertOps).not.toHaveBeenCalled();
    }
  );

  it.each([
    "TURNSTILE_SECRET_KEY",
    "CLOUDFLARE_R2_ACCOUNT_ID",
    "CLOUDFLARE_R2_ACCESS_KEY_ID",
    "CLOUDFLARE_R2_SECRET_ACCESS_KEY",
    "CLOUDFLARE_R2_BUCKET_NAME",
    "CLOUDFLARE_R2_PUBLIC_URL",
    "RETENTION_ENABLED",
    "SENTRY_DSN",
    "EMAIL_FROM",
    "SMTP_HOST",
    "DISCORD_ALERT_WEBHOOK_URL",
  ] as const)("reports missing %s without rejecting startup", (key) => {
    runStartupPreflight({ ...configured, [key]: undefined, SENTRY_AUTH_TOKEN: "build-only-token" });
    expect(logger.error).toHaveBeenCalledOnce();
    expect(alertOps).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(key),
      expect.objectContaining({ level: "fatal" })
    );
  });

  it("reports all degraded integrations in one alert and highlights disabled retention", () => {
    runStartupPreflight({
      ...configured,
      SENTRY_DSN: "",
      TURNSTILE_SECRET_KEY: "",
      RETENTION_ENABLED: "true",
    });
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(alertOps).toHaveBeenCalledOnce();
    const [message] = vi.mocked(alertOps).mock.calls[0];
    expect(message).toContain("SENTRY_DSN");
    expect(message).toContain("TURNSTILE_SECRET_KEY");
    expect(message).toContain("RETENTION_ENABLED");
  });

  it("skips the integration audit for named sister deployments", () => {
    runStartupPreflight({
      ...configured,
      AHD_DEPLOYMENT_ENVIRONMENT: "world",
      SENTRY_ENVIRONMENT: "world",
      TURNSTILE_SECRET_KEY: undefined,
      DISCORD_ALERT_WEBHOOK_URL: undefined,
      EMAIL_FROM: undefined,
    });
    expect(logger.error).not.toHaveBeenCalled();
    expect(alertOps).not.toHaveBeenCalled();
  });

  it("still requires core configuration on a named deployment", () => {
    expect(() =>
      runStartupPreflight({
        ...configured,
        AHD_DEPLOYMENT_ENVIRONMENT: "world",
        SENTRY_ENVIRONMENT: "world",
        MONGODB_URI: undefined,
      })
    ).toThrow("MONGODB_URI");
  });

  it("keeps the integration audit on the production deployment", () => {
    runStartupPreflight({
      ...configured,
      SENTRY_ENVIRONMENT: "production",
      TURNSTILE_SECRET_KEY: undefined,
    });
    expect(logger.error).toHaveBeenCalledOnce();
    expect(alertOps).toHaveBeenCalledOnce();
  });

  it("recognizes Resend as an alternative to SMTP", () => {
    runStartupPreflight({ ...configured, SMTP_HOST: undefined, RESEND_API_KEY: "test-key" });
    expect(logger.error).not.toHaveBeenCalled();
    expect(alertOps).not.toHaveBeenCalled();
  });

  it("skips build, development and offline startup", () => {
    runStartupPreflight({ NODE_ENV: "production", NEXT_PHASE: PHASE_PRODUCTION_BUILD });
    runStartupPreflight({ NODE_ENV: "production", SINGLEPLAYER: "1" });
    runStartupPreflight({ NODE_ENV: "production", SINGLEPLAYER: "true" });
    runStartupPreflight({ NODE_ENV: "development" });
    expect(logger.fatal).not.toHaveBeenCalled();
    expect(alertOps).not.toHaveBeenCalled();
  });

  it("does not bypass hosted deployment safeguards for a singleplayer flag", () => {
    expect(() =>
      runStartupPreflight({
        ...configured,
        SINGLEPLAYER: "true",
        NEXT_PUBLIC_BASE_URL: "https://game.example.test",
      })
    ).toThrow("looks like a hosted deployment");
  });

  it("validates the worker without duplicate web integration alerts", () => {
    runStartupPreflight(
      {
        ...configured,
        TURNSTILE_SECRET_KEY: undefined,
        RETENTION_ENABLED: undefined,
      },
      "worker"
    );
    expect(logger.error).not.toHaveBeenCalled();
    expect(alertOps).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it("validates the worker even with a Next build phase in its environment", () => {
    expect(() =>
      runStartupPreflight(
        {
          ...configured,
          NEXT_PHASE: PHASE_PRODUCTION_BUILD,
          MONGODB_URI: undefined,
        },
        "worker"
      )
    ).toThrow("MONGODB_URI");
  });

  it("validates web replicas without sending duplicate integration alerts", () => {
    runStartupPreflight({ ...configured, DISABLE_DEV_BACKGROUND: "1", SENTRY_DSN: "" });
    expect(alertOps).not.toHaveBeenCalled();
    expect(() =>
      runStartupPreflight({ NODE_ENV: "production", DISABLE_DEV_BACKGROUND: "1" })
    ).toThrow("AUTH_SECRET");
  });
});
