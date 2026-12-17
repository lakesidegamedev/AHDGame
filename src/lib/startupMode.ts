export function shouldStartHostedBackgroundServices(
  env: Record<string, string | undefined>
): boolean {
  return env.DISABLE_DEV_BACKGROUND !== "1" && env.SINGLEPLAYER !== "1";
}

/** Refuse an ambiguous production schedule. */
export function assertCronOwner(env: Record<string, string | undefined>): void {
  if (
    env.NODE_ENV === "production" &&
    env.NEXT_PHASE !== "phase-production-build" &&
    shouldStartHostedBackgroundServices(env) &&
    env.CRON_OWNER !== "web" &&
    env.CRON_OWNER !== "worker" &&
    env.CRON_OWNER !== "none"
  ) {
    throw new Error("Fatal configuration error: CRON_OWNER must be web, worker, or none");
  }
}

export function shouldRunCronInWebProcess(env: Record<string, string | undefined>): boolean {
  assertCronOwner(env);
  return (
    shouldStartHostedBackgroundServices(env) &&
    env.CRON_OWNER !== "worker" &&
    env.CRON_OWNER !== "none"
  );
}

/** Is this process the dedicated cron worker? Only `scripts/turn-worker.ts` sets it. */
export function isCronWorkerProcess(env: Record<string, string | undefined>): boolean {
  return env.CRON_OWNER === "worker";
}
