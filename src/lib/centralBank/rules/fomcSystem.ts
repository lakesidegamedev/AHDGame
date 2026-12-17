import type { GameConfig } from "@/lib/db/types/gameConfig";

export type FomcSystemConfig = Partial<Pick<GameConfig, "fomcEnabled">>;

/**
 * Whether the US FOMC committee runs rate meetings. Enabled when the field is
 * absent or true; only an explicit false hands direct rate setting to the
 * Federal Chair while keeping the same cooldown and rate limits.
 */
export function isFomcEnabled(config: FomcSystemConfig | null | undefined): boolean {
  return config?.fomcEnabled !== false;
}
