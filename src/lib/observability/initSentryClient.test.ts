import { describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { initSentryClient } from "./initSentryClient";

vi.mock("@sentry/nextjs", () => ({ init: vi.fn(), captureRouterTransitionStart: vi.fn() }));
vi.mock("./scrubSentryEvent", () => ({ scrubSentryEvent: (event: unknown) => event }));

describe("market cleanup error reporting", () => {
  it("drops the tagged abort and retains an ordinary timeout or untagged abort", () => {
    initSentryClient();
    const beforeSend = vi.mocked(Sentry.init).mock.calls[0][0].beforeSend!;
    const event = (type: string, value: string): Sentry.ErrorEvent => ({
      type: undefined,
      exception: { values: [{ type, value }] },
    });
    expect(
      beforeSend(event("AbortError", "Market polling stopped after view cleanup"), {})
    ).toBeNull();
    const timeout = event("TimeoutError", "signal timed out");
    expect(beforeSend(timeout, {})).toBe(timeout);
    const abort = event("AbortError", "signal is aborted without reason");
    expect(beforeSend(abort, {})).toBe(abort);
  });
});

describe("AHDClient shell plugin refusals", () => {
  const refusal = (value: string): Sentry.ErrorEvent => ({
    type: undefined,
    exception: {
      values: [
        {
          type: "UnhandledRejection",
          value: `Non-Error promise rejection captured with value: ${value}`,
        },
      ],
    },
  });

  it("drops the refusal only inside the shell and keeps other rejections", () => {
    initSentryClient();
    const beforeSend = vi.mocked(Sentry.init).mock.calls.at(-1)![0].beforeSend!;
    const linkRefusal = refusal("Command plugin:opener|open_url not allowed by ACL");

    vi.stubGlobal("window", {});
    expect(beforeSend(linkRefusal, {})).toBe(linkRefusal);

    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    expect(beforeSend(linkRefusal, {})).toBeNull();
    const queuedMessageRefusal: Sentry.ErrorEvent = {
      type: undefined,
      message: "Command plugin:opener|open_url not allowed by ACL",
    };
    expect(beforeSend(queuedMessageRefusal, {})).toBeNull();
    const other = refusal("Command plugin:fs|read_file not allowed by ACL");
    expect(beforeSend(other, {})).toBe(other);
    vi.unstubAllGlobals();
  });
});

describe("page translator recursion", () => {
  it("drops stack overflow only on a translated page", async () => {
    const { isPageTranslated, isTranslatorDomRecursion } =
      await import("@/lib/observability/sentryFilters");
    const overflow = "Maximum call stack size exceeded.";
    expect(
      isTranslatorDomRecursion(overflow, isPageTranslated({ className: "translated-ltr" }))
    ).toBe(true);
    expect(
      isTranslatorDomRecursion("Na", isPageTranslated({ className: "dark translated-rtl" }))
    ).toBe(true);
    expect(isTranslatorDomRecursion(overflow, isPageTranslated({ className: "dark" }))).toBe(false);
    expect(isTranslatorDomRecursion("Boom", true)).toBe(false);
  });
});

describe("browser request cancellation", () => {
  it("drops the exact browser abort but preserves timeouts, custom aborts and error chains", () => {
    initSentryClient();
    const beforeSend = vi.mocked(Sentry.init).mock.calls.at(-1)![0].beforeSend!;
    const event = (type: string, value: string): Sentry.ErrorEvent => ({
      type: undefined,
      exception: { values: [{ type, value }] },
    });
    expect(beforeSend(event("AbortError", "The user aborted a request."), {})).toBeNull();
    expect(beforeSend(event("AbortError", "The operation was aborted."), {})).toBeNull();
    for (const kept of [
      event("TimeoutError", "The user aborted a request."),
      event("Error", "The user aborted a request."),
      event("AbortError", "database operation aborted"),
      event("MapLoadError", "Map data request failed: The user aborted a request."),
    ])
      expect(beforeSend(kept, {})).toBe(kept);
    const chained = event("AbortError", "The user aborted a request.");
    chained.exception!.values!.push({ type: "TypeError", value: "broken application" });
    expect(beforeSend(chained, {})).toBe(chained);
  });
});
