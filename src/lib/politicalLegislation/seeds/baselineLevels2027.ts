/** 2027 program level overrides. Unlisted programs retain their pre-2027 anchor. */
export const BASELINE_LEVEL_OVERRIDES_2027: Record<string, 0 | 1 | 2 | 3 | 4> = {
  // Modern antitrust regimes across all six active 2027 economies open at
  // Structural Enforcement (level 3, 50% breakup threshold); earlier presets
  // retain their historical baselines via the 2023 anchor.
  "us.economy.competition.primary": 3,
  "uk.economy.competition.primary": 3,
  "ca.economy.competition.primary": 3,
  "cn.economy.competition.primary": 3,
  "de.economy.competition.primary": 3,
  "jp.economy.competition.primary": 3,
};
