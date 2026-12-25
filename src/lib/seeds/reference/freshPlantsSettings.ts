import type { GameConfig } from "@/lib/db/types/gameConfig";

/**
 * Funded-market settings every fresh plants world (bootstrap and economy reset)
 * starts with. A seeded world starts short of real demand: short plants build
 * in a quarter of the time, published prices move at most 4% a turn up to 3x
 * while scarcity memory moves at most 2.5% a turn, and the governor ramp
 * finishes in one turn. Leaving these unset falls back to the legacy 6%/turn
 * pace, 10x ceiling, full build duration, and 240-turn governor ramp.
 */
export const FRESH_PLANTS_SETTINGS = Object.freeze({
  producerShortageBuildFactor: 0.25,
  producerPriceMaxMove: 0.04,
  producerScarcityMaxMove: 0.025,
  producerPriceMaxMultiplier: 3,
  marketGovernorRampTurns: 1,
} as const satisfies Partial<GameConfig>);
