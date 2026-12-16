import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertLocalUploadsAllowed } from "./localUploads";
import { assertRegistrationVerificationAvailable, verifyTurnstileToken } from "@/lib/turnstile";

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("SINGLEPLAYER", undefined);
  vi.stubEnv("TURNSTILE_SECRET_KEY", undefined);
  vi.stubEnv("AHD_ALLOW_UNPROTECTED_REGISTRATION", undefined);
  vi.stubEnv("AHD_ALLOW_LOCAL_UPLOADS", undefined);
});

afterEach(() => vi.unstubAllEnvs());

describe("production registration protection", () => {
  it("fails closed when the secret is missing or blank and requires an explicit override", () => {
    expect(assertRegistrationVerificationAvailable).toThrow("temporarily unavailable");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "   ");
    vi.stubEnv("AHD_ALLOW_UNPROTECTED_REGISTRATION", "true");
    expect(assertRegistrationVerificationAvailable).toThrow("temporarily unavailable");

    vi.stubEnv("AHD_ALLOW_UNPROTECTED_REGISTRATION", "1");
    expect(assertRegistrationVerificationAvailable).not.toThrow();
  });

  it("still requires a token when the secret is configured despite the override", async () => {
    vi.stubEnv("AHD_ALLOW_UNPROTECTED_REGISTRATION", "1");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "test-secret");
    expect(assertRegistrationVerificationAvailable).not.toThrow();
    await expect(verifyTurnstileToken(undefined, "unknown")).resolves.toEqual({ ok: false });
  });

  it("preserves offline and development registration", () => {
    vi.stubEnv("SINGLEPLAYER", "true");
    expect(assertRegistrationVerificationAvailable).not.toThrow();
    vi.stubEnv("SINGLEPLAYER", undefined);
    vi.stubEnv("NODE_ENV", "development");
    expect(assertRegistrationVerificationAvailable).not.toThrow();
  });
});

describe("local upload fallback", () => {
  it("requires an explicit production override", () => {
    expect(assertLocalUploadsAllowed).toThrow("temporarily unavailable");
    vi.stubEnv("AHD_ALLOW_LOCAL_UPLOADS", "true");
    expect(assertLocalUploadsAllowed).toThrow("temporarily unavailable");
    vi.stubEnv("AHD_ALLOW_LOCAL_UPLOADS", "1");
    expect(assertLocalUploadsAllowed).not.toThrow();
  });

  it("allows local uploads in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(assertLocalUploadsAllowed).not.toThrow();
  });
});
