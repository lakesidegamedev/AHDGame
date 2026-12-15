import { expect, it } from "vitest";
import type * as Sentry from "@sentry/nextjs";
import { scrubSentryEvent } from "./scrubSentryEvent";

it("removes account and request data while preserving the diagnostic stack", () => {
  const event = {
    user: { email: "person@example.com" },
    request: { url: "https://game.example/path?email=person@example.com", data: "secret" },
    exception: {
      values: [
        {
          value: "Failure for person@example.com",
          stacktrace: { frames: [{ filename: "app.ts" }] },
        },
      ],
    },
    breadcrumbs: [{ message: "person@example.com clicked", data: { input: "private" } }],
    extra: { player: "private" },
  };

  const result = scrubSentryEvent(event as unknown as Sentry.ErrorEvent);
  expect(result.user).toBeUndefined();
  expect(result.request).toEqual({ url: "https://game.example/path" });
  expect(result.exception?.values?.[0]?.value).toBe("Failure for [email]");
  expect(result.exception?.values?.[0]?.stacktrace?.frames?.[0]?.filename).toBe("app.ts");
  expect(result.breadcrumbs?.[0]).toEqual({ message: "[email] clicked" });
  expect(result.extra).toBeUndefined();
});

it("keeps only the opaque account id from the user", () => {
  const result = scrubSentryEvent({
    type: undefined,
    user: { id: "u123", email: "person@example.com", username: "name", ip_address: "1.2.3.4" },
  } as Sentry.ErrorEvent);
  expect(result.user).toEqual({ id: "u123" });
});

it("keeps request paths, methods, statuses and navigation in breadcrumbs, nothing else", () => {
  const result = scrubSentryEvent({
    type: undefined,
    breadcrumbs: [
      {
        category: "fetch",
        data: {
          method: "POST",
          url: "https://ahousedividedgame.com/api/actions/execute?token=secret#x",
          status_code: 409,
          request_body_size: 40,
        },
      },
      { category: "navigation", data: { from: "/country/CA?tab=1", to: "/actions?ref=mail" } },
      { category: "ui.click", message: "button.primary", data: { value: "typed text" } },
    ],
  } as Sentry.ErrorEvent);
  expect(result.breadcrumbs?.[0].data).toEqual({
    method: "POST",
    url: "/api/actions/execute",
    status_code: 409,
  });
  expect(result.breadcrumbs?.[1].data).toEqual({ from: "/country/CA", to: "/actions" });
  expect(result.breadcrumbs?.[2]).toEqual({ category: "ui.click", message: "button.primary" });
});

it("keeps a single bounded watchdog memory context and clears the raw extras", () => {
  const result = scrubSentryEvent({
    type: undefined,
    tags: { source: "heapWatchdog", reason: "rss" },
    contexts: { memory: { password: "private" }, runtime: { name: "node" } },
    extra: {
      heapUsed: 200,
      heapSizeLimit: 256,
      rss: 500,
      rssPct: 0.9,
      uptimeSec: Infinity,
      external: -1,
      heapUsedPct: "not a number",
      topConstructors: ["/private/source.ts"],
      heapSpaces: [
        { name: "old_space", usedBytes: 200, path: "/private/source.ts" },
        { name: "/private/source.ts", sizeBytes: 250 },
      ],
      recentTurnDeltas: Array.from({ length: 20 }, (_, turn) => ({
        turn,
        deltaBytes: -15,
        durationMs: 300,
        path: "/private/source.ts",
      })),
    },
  } as Sentry.ErrorEvent);

  expect(result.extra).toBeUndefined();
  expect(result.contexts).toEqual({
    runtime: { name: "node" },
    memory: {
      heapUsed: 200,
      heapSizeLimit: 256,
      rss: 500,
      rssPct: 0.9,
      heapSpaces: [{ name: "old_space", usedBytes: 200 }],
      recentTurnDeltas: Array.from({ length: 10 }, (_, turn) => ({
        turn,
        deltaBytes: -15,
        durationMs: 300,
      })),
    },
  });
  const memory = result.contexts?.memory;
  expect(scrubSentryEvent(result).contexts?.memory).toEqual(memory);
});

it("drops memory data on unrelated events", () => {
  const result = scrubSentryEvent({
    type: undefined,
    contexts: { memory: { heapUsed: 200, connection: "private" } },
    extra: { heapUsed: 200 },
  } as Sentry.ErrorEvent);

  expect(result.contexts?.memory).toBeUndefined();
  expect(result.extra).toBeUndefined();
});

it("redacts multiple email addresses next to punctuation and drops request fragments", () => {
  const result = scrubSentryEvent({
    type: undefined,
    message: "Failed for (Jane.Doe+test@example.co.uk), then second@example.test.",
    request: { url: "https://game.example/path#private" },
  } as Sentry.ErrorEvent);
  expect(result.message).toBe("Failed for ([email]), then [email].");
  expect(result.request?.url).toBe("https://game.example/path");
});
