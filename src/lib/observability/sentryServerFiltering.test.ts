import { describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import "../../../sentry.server.config";

vi.mock("@sentry/nextjs", () => ({ init: vi.fn() }));

const beforeSend = vi.mocked(Sentry.init).mock.calls[0]?.[0]?.beforeSend;
if (!beforeSend) throw new Error("Server Sentry beforeSend is not configured");

function disconnectEvent(): Sentry.ErrorEvent {
  return {
    type: undefined,
    exception: {
      values: [
        {
          type: "Error",
          value: "The destination stream closed early.",
          mechanism: { type: "auto.function.nextjs.on_request_error", handled: false },
          stacktrace: {
            frames: [
              { filename: "node:internal/streams/destroy", in_app: false },
              { filename: "node:events", in_app: false },
              {
                filename:
                  "/app/node_modules/next/dist/compiled/next-server/app-page-turbo.runtime.prod.js",
                in_app: false,
              },
            ],
          },
        },
      ],
    },
  };
}

describe("server Sentry disconnect filtering", () => {
  it("drops the captured Next.js rendering stream close without app frames", () => {
    expect(beforeSend(disconnectEvent(), {})).toBeNull();
  });

  it("retains a stream close that reaches application code", () => {
    const event = disconnectEvent();
    event.exception!.values![0].stacktrace!.frames!.push({
      filename: "src/lib/render.ts",
      in_app: true,
    });
    expect(beforeSend(event, {})).not.toBeNull();
  });

  it("retains an app frame even when the SDK omits the in_app flag", () => {
    const event = disconnectEvent();
    event.exception!.values![0].stacktrace!.frames!.push({ filename: "src/lib/render.ts" });
    expect(beforeSend(event, {})).not.toBeNull();
  });

  it("retains stream failures without the Next.js request-error mechanism", () => {
    const event = disconnectEvent();
    event.exception!.values![0].mechanism = { type: "generic", handled: false };
    expect(beforeSend(event, {})).not.toBeNull();
  });

  it("retains incomplete stacks and actual stream-write errors", () => {
    const noFrames = disconnectEvent();
    noFrames.exception!.values![0].stacktrace = undefined;
    expect(beforeSend(noFrames, {})).not.toBeNull();
    const writeError = disconnectEvent();
    writeError.exception!.values![0].value = "The destination stream errored while writing data.";
    expect(beforeSend(writeError, {})).not.toBeNull();
  });

  it("retains another exception chained to the framework disconnect", () => {
    const event = disconnectEvent();
    event.exception!.values!.push({ type: "TypeError", value: "render failed" });
    expect(beforeSend(event, {})).not.toBeNull();
  });
});

function requestAbortEvent(): Sentry.ErrorEvent {
  return {
    type: undefined,
    exception: {
      values: [
        {
          type: "Error",
          value: "aborted",
          mechanism: { type: "auto.function.nextjs.on_request_error", handled: false },
          stacktrace: {
            frames: [
              { filename: "node:_http_server", function: "abortIncoming", in_app: false },
              { filename: "node:events", in_app: false },
            ],
          },
        },
      ],
    },
  };
}

describe("Node incoming request cancellation", () => {
  const hint = { originalException: Object.assign(new Error("aborted"), { code: "ECONNRESET" }) };
  it("drops a proven Node HTTP client disconnect", () => {
    expect(beforeSend(requestAbortEvent(), hint)).toBeNull();
  });
  it("keeps ambiguous aborted messages and outbound connection resets", () => {
    expect(beforeSend(requestAbortEvent(), {})).not.toBeNull();
    const outbound = requestAbortEvent();
    outbound.exception!.values![0].stacktrace!.frames![0].filename = "node:_http_client";
    expect(beforeSend(outbound, hint)).not.toBeNull();
  });
  it("keeps application errors, chained failures and incomplete events", () => {
    const app = requestAbortEvent();
    app.exception!.values![0].stacktrace!.frames!.push({ filename: "src/lib/service.ts" });
    expect(beforeSend(app, hint)).not.toBeNull();
    const chain = requestAbortEvent();
    chain.exception!.values!.push({ type: "MongoServerError", value: "transaction aborted" });
    expect(beforeSend(chain, hint)).not.toBeNull();
    const noStack = requestAbortEvent();
    noStack.exception!.values![0].stacktrace = undefined;
    expect(beforeSend(noStack, hint)).not.toBeNull();
    const manual = requestAbortEvent();
    manual.exception!.values![0].mechanism = { type: "generic", handled: true };
    expect(beforeSend(manual, hint)).not.toBeNull();
  });
});

describe("server fault preservation", () => {
  it.each([
    ["MongoServerError", "operation exceeded time limit"],
    ["MongoServerError", "Transaction has been aborted."],
    ["MongoServerError", "E11000 duplicate key error"],
    ["TurnMustStopError", "corporationTurn must succeed"],
    ["TimeoutError", "The operation was aborted."],
    ["AbortError", "The user aborted a request."],
  ])("retains %s: %s", (type, value) => {
    const event: Sentry.ErrorEvent = { type: undefined, exception: { values: [{ type, value }] } };
    expect(beforeSend(event, {})).not.toBeNull();
  });
});
