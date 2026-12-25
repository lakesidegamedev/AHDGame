import { describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";

// Only the header rules are under test. The real plugins load a native file
// watcher that cannot be loaded twice in one test worker.
vi.mock("next-intl/plugin", () => ({
  default: () => (config: unknown) => config,
}));
vi.mock("@sentry/nextjs/config", () => ({
  withSentryConfig: (config: unknown) => config,
}));

describe("page header rules", () => {
  it("never set no-transform on pages or API routes, which switches off compression", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const checkedRules = rules.filter((rule) => rule.source !== "/sw.js");
    expect(checkedRules.length).toBeGreaterThan(0);
    for (const rule of checkedRules) {
      for (const header of rule.headers) {
        if (header.key.toLowerCase() === "cache-control") {
          expect(header.value, rule.source).not.toContain("no-transform");
        }
      }
    }
    const swRule = rules.find((rule) => rule.source === "/sw.js");
    const swCache = swRule?.headers.find((h) => h.key.toLowerCase() === "cache-control");
    expect(swCache?.value).toContain("no-transform");
  });
});
