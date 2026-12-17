import type { GameConfig } from "@/lib/db/types/gameConfig";

export function isMoneySupplyEnabledFromConfig(
  config?: Pick<GameConfig, "moneySupplyEnabled"> | null
): boolean {
  return config?.moneySupplyEnabled === true;
}
