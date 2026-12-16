import { configuredBuildCommit } from "@/lib/config/deployment";
import { serverEnv } from "@/lib/config/read";

/**
 * The deployed source a turn ran on. Stamped on every turn log so turn
 * timings can be attributed to the exact release that produced them, instead
 * of being inferred from deploy times.
 */
export interface TurnBuild {
  /** Full or abbreviated lowercase git commit SHA of the running deployment. */
  commit: string;
  /**
   * Behaviour version of the turn engine that ran the turn (e.g. "2.0.0").
   * Stamped per turn, because the engine can be switched by config without a
   * deploy; `commit` alone cannot say which rules produced a world.
   */
  engineVersion?: string;
}

/** Read the deployed commit from the hosting environment, if it is known. */
export function currentTurnBuild(
  env: Record<string, string | undefined> = serverEnv()
): TurnBuild | undefined {
  const raw = configuredBuildCommit(env);
  const commit = raw?.trim().toLowerCase();
  return commit && /^[0-9a-f]{7,40}$/.test(commit) ? { commit } : undefined;
}
