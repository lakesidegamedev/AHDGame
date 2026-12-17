import { NEUTRAL_STAT, STAT_MAX } from "@/lib/stats/statsConstants";
import { calculateAlignmentMultiplier } from "@/lib/utils/demographicAlignment";

export const PRESIDENTIAL_POLICY_DEBATE_PHASES = ["primary", "general"] as const;
export type PresidentialPolicyDebatePhase = (typeof PRESIDENTIAL_POLICY_DEBATE_PHASES)[number];

export const PRESIDENTIAL_DEBATE_POSITIONS = [-4, 0, 4] as const;
export type PresidentialDebatePosition = (typeof PRESIDENTIAL_DEBATE_POSITIONS)[number];
export type PresidentialDebateResponse = {
  economic: PresidentialDebatePosition;
  social: PresidentialDebatePosition;
};

type Positions = { economic: number; social: number };

interface DebateWindow {
  opensTurn: number;
  closesTurn: number;
}

export function presidentialPolicyDebateWindow(
  election: { startTurn?: number; primaryEndTurn?: number; endTurn?: number },
  phase: PresidentialPolicyDebatePhase
): DebateWindow | null {
  const start = phase === "primary" ? election.startTurn : election.primaryEndTurn;
  const end = phase === "primary" ? election.primaryEndTurn : election.endTurn;
  if (start === undefined || end === undefined || end - start < 3) return null;
  // Keep the result ahead of nomination or vote close, even in a short phase.
  return { opensTurn: Math.max(start + 1, end - 12), closesTurn: end - 1 };
}

export function automaticPresidentialDebateResponse(
  platform: Positions
): PresidentialDebateResponse {
  const position = (value: number): PresidentialDebatePosition =>
    value < -2 ? -4 : value > 2 ? 4 : 0;
  return { economic: position(platform.economic), social: position(platform.social) };
}

export function presidentialDebateFavorability(input: {
  response: PresidentialDebateResponse;
  platform: Positions;
  audience: Positions;
  debateStat?: number;
}): number {
  const { response, platform, audience } = input;
  const appeal = calculateAlignmentMultiplier(
    response.economic,
    response.social,
    audience.economic,
    audience.social
  );
  const consistency = calculateAlignmentMultiplier(
    response.economic,
    response.social,
    platform.economic,
    platform.social
  );
  const debate = Math.max(0, Math.min(STAT_MAX, input.debateStat ?? NEUTRAL_STAT));
  const score =
    (appeal - 0.6) * 5 +
    (consistency - 0.6) * 2 +
    (debate - NEUTRAL_STAT) / Math.max(1, STAT_MAX - NEUTRAL_STAT);
  return Math.round(Math.max(-4, Math.min(4, score)));
}
