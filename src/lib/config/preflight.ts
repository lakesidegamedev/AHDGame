import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { alertOps } from "@/lib/observability/alertOps";
import { logger } from "@/lib/observability/logger";
import { isSingleplayer } from "@/lib/singleplayer";
import { shouldStartHostedBackgroundServices } from "@/lib/startupMode";

const R2_KEYS = [
  "CLOUDFLARE_R2_ACCOUNT_ID",
  "CLOUDFLARE_R2_ACCESS_KEY_ID",
  "CLOUDFLARE_R2_SECRET_ACCESS_KEY",
  "CLOUDFLARE_R2_BUCKET_NAME",
  "CLOUDFLARE_R2_PUBLIC_URL",
] as const;

export function runStartupPreflight(env: NodeJS.ProcessEnv = process.env): void {
  if (
    env.NODE_ENV !== "production" ||
    env.NEXT_PHASE === PHASE_PRODUCTION_BUILD ||
    isSingleplayer(env)
  ) {
    return;
  }

  const required: string[] = [];
  if (!(env.MONGODB_URI || env.MONGO_URL)?.trim()) required.push("MONGODB_URI");
  if (!env.AUTH_SECRET?.trim() || env.AUTH_SECRET.length < 16) required.push("AUTH_SECRET");
  if (env.CRON_OWNER !== "web" && env.CRON_OWNER !== "worker" && env.CRON_OWNER !== "none") {
    required.push("CRON_OWNER");
  }

  if (required.length > 0) {
    const error = new Error(`Invalid multiplayer startup configuration: ${required.join(", ")}`);
    logger.fatal("preflight", "Required configuration is missing or invalid", error, { required });
    throw error;
  }

  // Only the primary web process reports integration status for its deployment.
  if (!shouldStartHostedBackgroundServices(env)) return;

  const problems: string[] = [];
  if (!env.DISCORD_ALERT_WEBHOOK_URL?.trim()) {
    problems.push("DISCORD_ALERT_WEBHOOK_URL missing for ops alert delivery");
  }
  if (!env.TURNSTILE_SECRET_KEY?.trim()) problems.push("TURNSTILE_SECRET_KEY missing");
  const missingR2Keys = R2_KEYS.filter((key) => !env[key]?.trim());
  if (missingR2Keys.length > 0) problems.push(`R2 incomplete (${missingR2Keys.join(", ")})`);
  if (!env.EMAIL_FROM?.trim() || (!env.SMTP_HOST?.trim() && !env.RESEND_API_KEY?.trim())) {
    problems.push("Email needs EMAIL_FROM and either SMTP_HOST or RESEND_API_KEY");
  }
  if (env.RETENTION_ENABLED !== "1") {
    const message = "Retention is disabled (RETENTION_ENABLED must be 1)";
    logger.warn("preflight", message, { dependency: "retention" });
    problems.push(message);
  }
  if (!env.SENTRY_DSN?.trim()) problems.push("SENTRY_DSN missing for server runtime reporting");
  if (problems.length === 0) return;

  logger.error("preflight", "Production integrations are degraded", undefined, { problems });
  alertOps(`Production integrations are degraded: ${problems.join("; ")}`, {
    level: "fatal",
    tags: { component: "preflight" },
  });
}
