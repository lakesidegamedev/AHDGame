/**
 * What a foreign minister's two standing choices do each turn. The office tab
 * and the turn both read these numbers, so the text cannot drift from the effect.
 */
import type { CabinetSetting } from "@/lib/db/types";

type Effects = Readonly<Record<string, number>>;

export const TRADE_ENVOY_EFFECTS: Effects = { "economic.tradeBalance": 0.02 };

const AID_COST = { "governance.budgetBalance": -0.01 } as const;

export type AidPriority = "economic" | "humanitarian" | "security";

export const AID_PRIORITY_EFFECTS: Readonly<Record<AidPriority, Effects>> = {
  economic: { "economic.gdpGrowth": 0.02, ...AID_COST },
  humanitarian: { "governance.publicTrust": 0.02, ...AID_COST },
  security: { "publicSafety.publicSafetyConfidence": 0.02, ...AID_COST },
};

/** Combined national effect of the envoy and aid choices saved for one seat. */
export function foreignSettingEffects(
  setting: Partial<Pick<CabinetSetting, "targetCountryId" | "aidPriority">>
): Record<string, number> {
  const total: Record<string, number> = {};
  const sources = [
    setting.targetCountryId ? TRADE_ENVOY_EFFECTS : null,
    setting.aidPriority ? AID_PRIORITY_EFFECTS[setting.aidPriority as AidPriority] : null,
  ];
  for (const effects of sources) {
    for (const [metric, modifier] of Object.entries(effects ?? {})) {
      total[metric] = (total[metric] ?? 0) + modifier;
    }
  }
  return total;
}
