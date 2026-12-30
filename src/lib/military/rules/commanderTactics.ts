/**
 * Between-offensive commander tactics and recon intelligence rules.
 * Pure counter matrix bounded in [0.88, 1.14]; neutral 1.0 when omitted.
 */
export type CommanderTactic =
  | "standard"
  | "armored_breakthrough"
  | "defense_in_depth"
  | "attrition_barrage"
  | "air_land_blitz"
  | "elastic_withdrawal";

export interface PendingDefensiveTactic {
  tactic: CommanderTactic;
  reconLevel: 0 | 1 | 2;
  setByCharacterId: string;
  setTurn: number;
}

export const COMMANDER_TACTICS: readonly CommanderTactic[] = [
  "standard",
  "armored_breakthrough",
  "defense_in_depth",
  "attrition_barrage",
  "air_land_blitz",
  "elastic_withdrawal",
];

export const COMMANDER_TACTIC_LABELS: Record<CommanderTactic, string> = {
  standard: "Standard Doctrine",
  armored_breakthrough: "Armored Breakthrough",
  defense_in_depth: "Defense in Depth",
  attrition_barrage: "Attrition Barrage",
  air_land_blitz: "Air-Land Blitz",
  elastic_withdrawal: "Elastic Withdrawal",
};

export const COMMANDER_TACTIC_DESCRIPTIONS: Record<CommanderTactic, string> = {
  standard: "Balanced combined-arms approach with no tactical bonus or penalty.",
  armored_breakthrough: "Concentrates shock armor to shatter fixed barrages and thin lines.",
  defense_in_depth: "Layered strongpoints that blunt armored thrusts and blitz attacks.",
  attrition_barrage: "Sustained indirect fire that grinds down static defenses.",
  air_land_blitz: "Rapid maneuver and air strikes to outpace artillery setups.",
  elastic_withdrawal: "Trades space deliberately to bleed breakthroughs and spare forces.",
};

export function isCommanderTactic(value: unknown): value is CommanderTactic {
  return COMMANDER_TACTICS.includes(value as CommanderTactic);
}

/** Counter table: edge bonus awarded to the attacker against the defender. */
const ATTACKER_EDGE: Record<CommanderTactic, Partial<Record<CommanderTactic, number>>> = {
  standard: {},
  armored_breakthrough: {
    attrition_barrage: 0.08,
    standard: 0.03,
    defense_in_depth: -0.08,
    elastic_withdrawal: -0.06,
  },
  defense_in_depth: {
    armored_breakthrough: 0.08,
    air_land_blitz: 0.06,
    attrition_barrage: -0.07,
  },
  attrition_barrage: {
    defense_in_depth: 0.08,
    standard: 0.03,
    air_land_blitz: -0.08,
    armored_breakthrough: -0.06,
  },
  air_land_blitz: {
    attrition_barrage: 0.09,
    elastic_withdrawal: 0.05,
    defense_in_depth: -0.07,
  },
  elastic_withdrawal: {
    armored_breakthrough: 0.07,
    attrition_barrage: 0.03,
    air_land_blitz: -0.06,
  },
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface TacticMatchupResult {
  attackerTactic: CommanderTactic;
  defenderTactic: CommanderTactic;
  attackerMult: number;
  defenderMult: number;
  note: string;
}

export function resolveTacticMatchup(
  attackerTactic: CommanderTactic = "standard",
  defenderTactic: CommanderTactic = "standard",
  attackerRecon = 0,
  defenderRecon = 0
): TacticMatchupResult {
  if (attackerTactic === "standard" && defenderTactic === "standard") {
    return {
      attackerTactic,
      defenderTactic,
      attackerMult: 1,
      defenderMult: 1,
      note: "Both commanders fought with standard doctrine.",
    };
  }
  const baseEdge = ATTACKER_EDGE[attackerTactic][defenderTactic] ?? 0;
  const reconShift =
    (Math.max(0, Math.min(2, attackerRecon)) - Math.max(0, Math.min(2, defenderRecon))) * 0.025;
  const net = clamp(baseEdge + reconShift, -0.12, 0.14);
  const attackerMult = Math.round(clamp(1 + net, 0.88, 1.14) * 1000) / 1000;
  const defenderMult = Math.round(clamp(1 - net * 0.75, 0.88, 1.14) * 1000) / 1000;

  const attLabel = COMMANDER_TACTIC_LABELS[attackerTactic];
  const defLabel = COMMANDER_TACTIC_LABELS[defenderTactic];
  let note = `${attLabel} met ${defLabel} evenly.`;
  if (net >= 0.03) {
    note = `${attLabel} countered ${defLabel} (+${Math.round(net * 100)}% tactical edge).`;
  } else if (net <= -0.03) {
    note = `${defLabel} blunted ${attLabel} (${Math.round(net * 100)}% attacker penalty).`;
  }
  return { attackerTactic, defenderTactic, attackerMult, defenderMult, note };
}

/** Forecast display uncertainty band (+/- percentage points) narrowed by recon. */
export function reconUncertaintyBand(reconLevel: number): number {
  const clamped = Math.max(0, Math.min(2, Math.floor(reconLevel)));
  if (clamped === 2) return 4;
  if (clamped === 1) return 9;
  return 14;
}
