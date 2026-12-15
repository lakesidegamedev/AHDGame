import { afterEach, describe, expect, it, vi } from "vitest";
import { authConfig } from "./auth";
import { runtimeConfig } from "./runtime";
import { servicesConfig } from "./services";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("public base URL", () => {
  it("reads overrides live and supplies the production URL when unset or empty", () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", undefined);
    expect(runtimeConfig.publicBaseUrl()).toBeUndefined();
    expect(runtimeConfig.publicBaseUrlOrDefault()).toBe("https://ahousedividedgame.com");

    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "https://preview.example.test/");
    expect(runtimeConfig.publicBaseUrl()).toBe("https://preview.example.test/");
    expect(runtimeConfig.publicBaseUrlOrDefault()).toBe("https://preview.example.test/");

    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "");
    expect(runtimeConfig.publicBaseUrl()).toBe("");
    expect(runtimeConfig.publicBaseUrlOrDefault()).toBe("https://ahousedividedgame.com");
  });
});

describe("test auth secret", () => {
  it("preserves live overrides and falls back only when the variable is missing", () => {
    vi.stubEnv("AUTH_SECRET", undefined);
    expect(authConfig.authSecret()).toBeUndefined();
    expect(authConfig.authSecretForTests()).toBe("test-secret-placeholder");

    vi.stubEnv("AUTH_SECRET", "fixture-auth-secret");
    expect(authConfig.authSecretForTests()).toBe("fixture-auth-secret");

    vi.stubEnv("AUTH_SECRET", "");
    expect(authConfig.authSecretForTests()).toBe("");
  });
});

describe("R2 public base URL", () => {
  it("removes the trailing slash from live overrides and leaves an unset URL undefined", () => {
    vi.stubEnv("CLOUDFLARE_R2_PUBLIC_URL", undefined);
    expect(servicesConfig.r2PublicBaseUrl()).toBeUndefined();

    vi.stubEnv("CLOUDFLARE_R2_PUBLIC_URL", "https://images.example.test/assets/");
    expect(servicesConfig.r2PublicBaseUrl()).toBe("https://images.example.test/assets");

    vi.stubEnv("CLOUDFLARE_R2_PUBLIC_URL", "https://other.example.test");
    expect(servicesConfig.r2PublicBaseUrl()).toBe("https://other.example.test");
  });
});
