/**
 * Simple request logging for API routes.
 * Logs method, path, status, and duration. Disabled in production by default
 * unless LOG_REQUESTS=1 is set.
 */
import { runtimeConfig } from "@/lib/config/runtime";
import { logger } from "@/lib/observability/logger";

const ENABLED = process.env.NODE_ENV !== "production" || runtimeConfig.logRequests();

export function logRequest(method: string, path: string, status: number, durationMs: number): void {
  if (!ENABLED) return;
  const data = { method, path, status, durationMs };
  if (status >= 500) {
    logger.error("API", "Request completed", undefined, data);
  } else if (status >= 400) {
    logger.warn("API", "Request completed", data);
  } else {
    logger.info("API", "Request completed", data);
  }
}
