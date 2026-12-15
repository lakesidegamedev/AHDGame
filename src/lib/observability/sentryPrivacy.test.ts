import { beforeAll, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";

import { logger } from "./logger";
import { initSentryClient } from "./initSentryClient";
import { dropSentryLog, SENTRY_DATA_COLLECTION, SENTRY_TRACE_LIFECYCLE } from "./sentryPrivacy";

vi.mock("@sentry/nextjs", () => ({
  init: vi.fn(),
  captureRouterTransitionStart: vi.fn(),
  captureException: vi.fn(),
  addBreadcrumb: vi.fn(),
}));

type InitOptions = NonNullable<Parameters<typeof Sentry.init>[0]>;

const runtimes: Record<string, InitOptions> = {};

beforeAll(async () => {
  const init = vi.mocked(Sentry.init);
  await import("../../../sentry.server.config");
  runtimes.server = init.mock.calls.at(-1)![0]!;
  await import("../../../sentry.edge.config");
  runtimes.edge = init.mock.calls.at(-1)![0]!;
  initSentryClient();
  runtimes.browser = init.mock.calls.at(-1)![0]!;
  expect(init).toHaveBeenCalledTimes(3);
});

describe("Sentry v11 privacy baseline", () => {
  it("turns off every v11 data collection category", () => {
    expect(SENTRY_DATA_COLLECTION).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    });
  });

  it("drops every log", () => {
    expect(dropSentryLog()).toBeNull();
  });

  for (const runtime of ["server", "edge", "browser"]) {
    describe(`${runtime} init`, () => {
      it("applies the shared data collection baseline", () => {
        expect(runtimes[runtime].dataCollection).toBe(SENTRY_DATA_COLLECTION);
      });

      it("keeps static transactions so transaction filters still run", () => {
        expect(runtimes[runtime].traceLifecycle).toBe(SENTRY_TRACE_LIFECYCLE);
        expect(SENTRY_TRACE_LIFECYCLE).toBe("static");
      });

      it("drops logs instead of relying on the removed enableLogs flag", () => {
        expect(runtimes[runtime].beforeSendLog).toBe(dropSentryLog);
      });

      it("does not pass options removed in v11", () => {
        expect(runtimes[runtime]).not.toHaveProperty("sendDefaultPii");
        expect(runtimes[runtime]).not.toHaveProperty("enableLogs");
      });

      it("keeps only the opaque account id from user identity", async () => {
        const event: Sentry.ErrorEvent = {
          type: undefined,
          user: { id: "account-1", email: "someone@example.com" },
          request: {
            url: "https://example.test/api/thing?token=abc",
            headers: { cookie: "session=1" },
            cookies: { session: "1" },
            data: { password: "x" },
            query_string: "token=abc",
          },
        };
        const sent = await runtimes[runtime].beforeSend!(event, {});
        expect(sent?.user).toEqual({ id: "account-1" });
        expect(sent?.request).toEqual({ url: "https://example.test/api/thing" });
      });
    });
  }

  it("keeps server and browser polling transactions filtered", () => {
    for (const runtime of ["server", "browser"]) {
      expect(runtimes[runtime].ignoreTransactions).toContain("GET /api/events");
      expect(runtimes[runtime].beforeSendTransaction).toBeTypeOf("function");
    }
  });
});

describe("console log privacy", () => {
  it("redacts paths and URI fields from all levels while reporting the original exception once", () => {
    const error = Object.assign(new Error("Could not open /srv/private path/config.json"), {
      path: "/srv/private path/config.json",
      cause: new Error("mongodb+srv://test-user:test-password@private.example/game"),
    });
    const data = {
      requestId: "diagnostic-1",
      metadata: {
        connectionString: "mongodb+srv://test-user:test-password@private.example/game",
        driver: { errorResponse: { errmsg: "Private database message" }, durationMs: 35 },
        windowsPath: "C:\\private dir\\code.ts",
        error,
      },
    };
    const spies = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
    for (const spy of spies) spy.mockImplementation(() => {});
    vi.mocked(Sentry.captureException).mockClear();

    try {
      logger.info("turn", "Read state", data);
      logger.warn("turn", "State unavailable", data);
      logger.error("turn", "Read failed", error, data);

      for (const spy of spies) {
        const output = JSON.stringify(spy.mock.calls);
        expect(output).toContain("diagnostic-1");
        expect(output).toContain("durationMs");
        expect(output).toContain("[redacted]");
        expect(output).not.toContain("private");
        expect(output).not.toContain("Private database message");
        expect(output).not.toContain("test-password");
      }
      expect(Sentry.captureException).toHaveBeenCalledExactlyOnceWith(
        error,
        expect.objectContaining({ tags: { component: "turn" } })
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("prints a driver error summary without its payload", () => {
    const driverError = Object.assign(new Error("Internal database host with query payload"), {
      name: "MongoServerError",
      code: 11000,
      keyValue: { privateValue: "example" },
    });
    const output = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      logger.fatal("db", "Write failed", driverError);
      expect(output).toHaveBeenCalledExactlyOnceWith(
        "[db] FATAL: Write failed",
        { name: "MongoServerError", message: "[redacted]", code: 11000 },
        ""
      );
    } finally {
      output.mockRestore();
    }
  });
});
