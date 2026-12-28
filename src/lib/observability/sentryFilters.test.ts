import { describe, expect, it } from "vitest";

import {
  isBrowserRequestAbort,
  isBrowserRequestAbortEvent,
  isFramelessChunkSyntaxError,
  isValuelessNonErrorRejection,
  isMarketPollingTeardown,
} from "./sentryFilters";

describe("market polling teardown", () => {
  const event = (type: string, value: string) => ({ exception: { values: [{ type, value }] } });
  it("recognizes the explicitly tagged cancellation without relying on source maps", () => {
    expect(
      isMarketPollingTeardown(event("AbortError", "Market polling stopped after view cleanup"))
    ).toBe(true);
  });
  it("preserves timeouts, untagged aborts and application failures", () => {
    expect(isMarketPollingTeardown(event("AbortError", "signal is aborted without reason"))).toBe(
      false
    );
    expect(
      isMarketPollingTeardown(event("TimeoutError", "Market polling stopped after view cleanup"))
    ).toBe(false);
    expect(
      isMarketPollingTeardown(event("Error", "Market polling stopped after view cleanup"))
    ).toBe(false);
    expect(isMarketPollingTeardown({})).toBe(false);
  });
});

describe("isValuelessNonErrorRejection", () => {
  it("drops the classic value: undefined rejection with no originalException", () => {
    expect(
      isValuelessNonErrorRejection(
        "Non-Error promise rejection captured with value: undefined",
        undefined
      )
    ).toBe(true);
  });

  it("drops the value: null and empty-value variants", () => {
    expect(
      isValuelessNonErrorRejection("Non-Error promise rejection captured with value: null", null)
    ).toBe(true);
    expect(
      isValuelessNonErrorRejection("Non-Error promise rejection captured with value:", undefined)
    ).toBe(true);
    expect(isValuelessNonErrorRejection("Non-Error promise rejection captured", undefined)).toBe(
      true
    );
  });

  it("tolerates surrounding whitespace", () => {
    expect(
      isValuelessNonErrorRejection(
        "  Non-Error promise rejection captured with value: undefined  ",
        undefined
      )
    ).toBe(true);
  });

  it("keeps a rejection that carries a real payload (has originalException)", () => {
    expect(
      isValuelessNonErrorRejection("Non-Error promise rejection captured with value: undefined", {
        some: "object",
      })
    ).toBe(false);
  });

  it("keeps a non-Error rejection whose reason stringifies to a real value", () => {
    expect(
      isValuelessNonErrorRejection(
        "Non-Error promise rejection captured with value: [object Object]",
        undefined
      )
    ).toBe(false);
    expect(
      isValuelessNonErrorRejection(
        "Non-Error promise rejection captured with value: Something broke",
        undefined
      )
    ).toBe(false);
  });

  it("keeps ordinary application errors", () => {
    expect(
      isValuelessNonErrorRejection("Cannot read properties of undefined (reading 'x')", undefined)
    ).toBe(false);
    expect(isValuelessNonErrorRejection("", undefined)).toBe(false);
  });
});

describe("browser abort signatures", () => {
  it("keeps missing, custom and non-error payloads", () => {
    for (const error of [
      undefined,
      null,
      "The user aborted a request.",
      {},
      { name: "AbortError" },
      new Error("aborted"),
      new DOMException("request deadline exceeded", "AbortError"),
    ]) {
      expect(isBrowserRequestAbort(error)).toBe(false);
    }
    expect(isBrowserRequestAbortEvent({})).toBe(false);
    expect(isBrowserRequestAbortEvent({ exception: { values: [] } })).toBe(false);
  });
});

describe("isFramelessChunkSyntaxError", () => {
  it("drops frame-less stale-chunk SyntaxErrors", () => {
    expect(
      isFramelessChunkSyntaxError({
        exception: { values: [{ type: "SyntaxError", value: "Unexpected end of input" }] },
      })
    ).toBe(true);
    expect(
      isFramelessChunkSyntaxError({
        exception: {
          values: [
            {
              type: "SyntaxError",
              value: "Invalid or unexpected token",
              stacktrace: { frames: [] },
            },
          ],
        },
      })
    ).toBe(true);
  });

  it("keeps SyntaxErrors with stack frames or other messages/types", () => {
    expect(
      isFramelessChunkSyntaxError({
        exception: {
          values: [
            {
              type: "SyntaxError",
              value: "Unexpected end of input",
              stacktrace: { frames: [{ filename: "app.js", function: "parseJson", in_app: true }] },
            },
          ],
        },
      })
    ).toBe(false);
    expect(
      isFramelessChunkSyntaxError({
        exception: { values: [{ type: "SyntaxError", value: "Unexpected token < in JSON" }] },
      })
    ).toBe(false);
    expect(
      isFramelessChunkSyntaxError({
        exception: { values: [{ type: "TypeError", value: "Unexpected end of input" }] },
      })
    ).toBe(false);
    expect(isFramelessChunkSyntaxError({})).toBe(false);
  });
});
