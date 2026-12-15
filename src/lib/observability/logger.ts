/**
 * Structured logger for critical paths.
 *
 * A thin wrapper over `console.*` (which the Sentry `consoleLoggingIntegration`
 * already mirrors into the error tracker's logs) that enforces a consistent shape:
 * `[component] message { ...data }`. Using it on critical paths (turn engine,
 * auth, stock purchases, elections) makes those logs greppable by component and
 * gives errors a captured exception with structured context — instead of bare
 * `console.error(err)` calls that lose the surrounding state.
 *
 * This is NOT a mass replacement for console.*; only reach for it where the
 * structured context and Sentry capture actually earn their keep.
 */
import * as Sentry from "@sentry/nextjs";

type LogData = Record<string, unknown>;

function format(component: string, message: string): string {
  return `[${component}] ${message}`;
}

const REDACTED = "[redacted]";
const PRIVATE_LOG_KEYS = new Set([
  "stack",
  "cause",
  "errors",
  "path",
  "filepath",
  "filename",
  "dest",
  "uri",
  "url",
  "connectionstring",
  "dburi",
  "dsn",
  "mongouri",
  "connection",
  "credentials",
  "password",
  "token",
  "authorization",
  "headers",
  "cookie",
  "cookies",
  "address",
  "host",
  "hostname",
  "servers",
  "topology",
  "errorresponse",
  "errorlabels",
  "errinfo",
  "keypattern",
  "keyvalue",
  "command",
  "query",
  "querystring",
  "serveraddress",
  "errmsg",
  "filter",
  "document",
  "writeerrors",
  "resultdocument",
]);

function consoleText(text: string): string {
  const lower = text.toLowerCase();
  // Omit the full value so spaces in paths or connection details cannot expose fragments.
  if (
    text.includes("/") ||
    text.includes("\\") ||
    text.includes("@") ||
    lower.includes("getaddrinfo") ||
    lower.includes("enoent") ||
    lower.includes("eacces") ||
    lower.includes("enotdir") ||
    lower.includes("duplicate key") ||
    lower.includes("e11000") ||
    (lower.includes("mongo") && lower.includes("error")) ||
    lower.includes("topologydescription") ||
    lower.includes("replicasetnoprimary")
  ) {
    return REDACTED;
  }
  return text;
}

function consoleError(error: Error): LogData {
  const rawName = error.name;
  const name =
    rawName.length <= 60 &&
    Array.from(rawName).every((char) =>
      "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".includes(char)
    )
      ? rawName
      : "Error";
  const driverError = name.startsWith("Mongo") || name.startsWith("BSON");
  const code = Object.getOwnPropertyDescriptor(error, "code")?.value;
  return {
    name,
    message: driverError ? REDACTED : consoleText(error.message),
    ...(typeof code === "number" && Number.isFinite(code) ? { code } : {}),
  };
}

function consoleValue(value: unknown, depth = 4): unknown {
  try {
    if (typeof value === "string") return consoleText(value);
    if (value === null || typeof value !== "object") {
      return typeof value === "function" || typeof value === "symbol" ? REDACTED : value;
    }
    if (value instanceof Error) return consoleError(value);
    if (depth === 0) return REDACTED;
    if (Array.isArray(value)) {
      return Array.from({ length: Math.min(value.length, 30) }, (_, index) =>
        consoleValue(Object.getOwnPropertyDescriptor(value, index)?.value, depth - 1)
      );
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return REDACTED;

    const entries = [];
    for (const key of Object.keys(value).slice(0, 30)) {
      if (consoleText(key) === REDACTED || PRIVATE_LOG_KEYS.has(key.toLowerCase())) continue;
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (field && "value" in field) {
        const contents =
          key.toLowerCase() === "error"
            ? consoleException(field.value)
            : consoleValue(field.value, depth - 1);
        entries.push([key, contents]);
      }
    }
    return Object.fromEntries(entries);
  } catch {
    return REDACTED;
  }
}

function consoleException(error: unknown): unknown {
  if (error !== null && typeof error === "object" && !(error instanceof Error)) return REDACTED;
  return consoleValue(error);
}

export const logger = {
  info(component: string, message: string, data?: LogData): void {
    // Below warn threshold, so this reaches Logs only via explicit breadcrumb —
    // enough for forensic context without capturing an event.
    console.log(format(component, consoleText(message)), consoleValue(data) ?? "");
    Sentry.addBreadcrumb({
      category: component,
      level: "info",
      message,
      data,
    });
  },

  warn(component: string, message: string, data?: LogData): void {
    // console.warn is mirrored to the error tracker's logs by the consoleLoggingIntegration.
    console.warn(format(component, consoleText(message)), consoleValue(data) ?? "");
  },

  /**
   * Log an error. If an `error` is supplied it is captured as a Sentry
   * exception (with component tag + data), otherwise a warning-level message is
   * captured so the failure is still queryable.
   */
  error(component: string, message: string, error?: unknown, data?: LogData): void {
    console.error(
      format(component, consoleText(message)),
      consoleException(error) ?? "",
      consoleValue(data) ?? ""
    );
    if (error !== undefined) {
      Sentry.captureException(error, {
        level: "error",
        tags: { component },
        extra: { message, ...data },
      });
    } else {
      Sentry.captureMessage(format(component, message), {
        level: "error",
        tags: { component },
        extra: data,
      });
    }
  },

  /** Unrecoverable failure — same as error() but flagged fatal for triage. */
  fatal(component: string, message: string, error?: unknown, data?: LogData): void {
    console.error(
      format(component, `FATAL: ${consoleText(message)}`),
      consoleException(error) ?? "",
      consoleValue(data) ?? ""
    );
    Sentry.captureException(error ?? new Error(message), {
      level: "fatal",
      tags: { component },
      extra: { message, ...data },
    });
  },
};
