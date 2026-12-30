// Pure, testable predicates for Sentry `beforeSend` filtering.
// Kept dependency-free so they can be unit-tested without booting the SDK.

interface StreamErrorEvent {
  exception?: {
    values?: Array<{
      type?: string;
      value?: string;
      mechanism?: { type?: string };
      stacktrace?: { frames?: Array<{ filename?: string; function?: string; in_app?: boolean }> };
    }>;
  };
}

/** Exact browser cancellation signatures; custom abort reasons remain actionable. */
export function isBrowserRequestAbort(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "AbortError" &&
    "message" in error &&
    (error.message === "The user aborted a request." ||
      error.message === "The operation was aborted.")
  );
}

export function isBrowserRequestAbortEvent(event: StreamErrorEvent): boolean {
  const values = event.exception?.values;
  return (
    values?.length === 1 &&
    isBrowserRequestAbort({ name: values[0].type, message: values[0].value })
  );
}

/** Only Node's incoming HTTP abort is a client disconnect; outbound resets are faults. */
export function isNodeIncomingRequestAbort(
  event: StreamErrorEvent,
  originalException: unknown
): boolean {
  const values = event.exception?.values;
  if (!values || values.length !== 1) return false;
  const value = values[0];
  if (
    value.type !== "Error" ||
    value.value !== "aborted" ||
    value.mechanism?.type !== "auto.function.nextjs.on_request_error" ||
    typeof originalException !== "object" ||
    originalException === null ||
    !("code" in originalException) ||
    originalException.code !== "ECONNRESET"
  )
    return false;
  const frames = value.stacktrace?.frames;
  return (
    !!frames?.length &&
    frames.some(
      (frame) => frame.filename === "node:_http_server" && frame.function === "abortIncoming"
    ) &&
    frames.every(
      (frame) =>
        frame.in_app !== true &&
        /^(?:node:_http_server$|node:events$|node:internal\/)/.test(frame.filename ?? "")
    )
  );
}

export const MARKET_POLLING_TEARDOWN = "Market polling stopped after view cleanup";

/** Only cancellations explicitly tagged by our market cleanup callbacks are expected. */
export function isMarketPollingTeardown(event: StreamErrorEvent): boolean {
  const values = event.exception?.values;
  return (
    values?.length === 1 &&
    values[0].type === "AbortError" &&
    values[0].value === MARKET_POLLING_TEARDOWN
  );
}

/** Next.js reports a render-stream close when its HTTP client disconnects. */
export function isNextRenderStreamDisconnect(event: StreamErrorEvent): boolean {
  const values = event.exception?.values;
  if (!values || values.length !== 1) return false;
  const value = values[0];
  if (
    value.value !== "The destination stream closed early." ||
    value.mechanism?.type !== "auto.function.nextjs.on_request_error"
  )
    return false;
  const frames = value.stacktrace?.frames;
  if (!frames?.length) return false;
  const isNextRenderFrame = (filename: string) =>
    /(?:^|\/)node_modules\/next\/dist\/compiled\/next-server\/app-page(?:-turbo)?(?:-experimental)?\.runtime\.prod\.js$/.test(
      filename
    );
  return (
    frames.some((frame) => isNextRenderFrame(frame.filename ?? "")) &&
    frames.every(
      (frame) =>
        frame.in_app !== true &&
        !!frame.filename &&
        (frame.filename.startsWith("node:") || isNextRenderFrame(frame.filename))
    )
  );
}

/**
 * Detects the classic "value-less non-Error promise rejection" noise
 * where a promise is rejected with no reason (`undefined`, `null`,
 * or empty), so the SDK synthesises a placeholder event with no stack and no
 * actionable payload. In production these are WebKit (Safari / iOS) rejecting
 * in-flight router-prefetch and fetch promises during navigation teardown.
 *
 * Scoped deliberately narrow so real errors are never dropped:
 *  - `originalException` must be absent (`undefined`/`null`). A genuine thrown
 *    value — even a non-Error object — carries an `originalException`, so it is
 *    reported.
 *  - The message must be one of the exact value-less SDK strings. A rejection
 *    carrying a real payload stringifies to "...with value: [object Object]"
 *    (or similar) and does NOT match, so it stays reported.
 */
export function isValuelessNonErrorRejection(message: string, originalException: unknown): boolean {
  // A real thrown value (Error or otherwise) is preserved as originalException;
  // only the value-less teardown noise has none.
  if (originalException !== undefined && originalException !== null) return false;

  const normalized = message.trim();
  return (
    normalized === "Non-Error promise rejection captured with value: undefined" ||
    normalized === "Non-Error promise rejection captured with value: null" ||
    normalized === "Non-Error promise rejection captured with value:" ||
    normalized === "Non-Error promise rejection captured"
  );
}

/** Browser page translators rewrite text nodes into nested `font` wrappers and tag the root element. */
export function isPageTranslated(root: { className?: string } | null | undefined): boolean {
  return /\btranslated-(ltr|rtl)\b/.test(root?.className ?? "");
}

/**
 * A translator re-wrapping React-managed text can recurse without bound inside
 * the framework. These errors have no cause in our code, so they are dropped
 * only when the page is actually translated.
 */
export function isTranslatorDomRecursion(message: string, translated: boolean): boolean {
  if (!translated) return false;
  return message === "Maximum call stack size exceeded." || /^Na$/.test(message);
}

/**
 * After a web deploy replaces hashed JS chunks, stale browser tabs can receive
 * HTML or an empty body and emit a frame-less SyntaxError before app code runs.
 * Any SyntaxError with stack frames (e.g. JSON.parse in app code) stays reported.
 */
export function isFramelessChunkSyntaxError(event: StreamErrorEvent): boolean {
  const values = event.exception?.values;
  if (!values || values.length !== 1) return false;
  const value = values[0];
  if (value.type !== "SyntaxError") return false;
  if (value.value !== "Unexpected end of input" && value.value !== "Invalid or unexpected token") {
    return false;
  }
  return !value.stacktrace?.frames?.length;
}
