const REACTION_TURNS = 48;
const MAJOR_SHIFT_DISTANCE = 2;
const MAX_PREFERENCE_LOSS = 0.08;

type Position = { economicPosition: number; socialPosition: number };

export interface IdeologyShiftBaseline extends Position {
  expiresTurn: number;
}

export interface ActiveIdeologyReaction {
  baseline: IdeologyShiftBaseline;
  platform: Position;
  turnsRemaining: number;
}

export function recordIdeologyShift(
  priorPosition: Position,
  priorBaseline: IdeologyShiftBaseline | undefined,
  turn: number
): IdeologyShiftBaseline {
  const baseline =
    priorBaseline && turn < priorBaseline.expiresTurn ? priorBaseline : priorPosition;
  return { ...baseline, expiresTurn: turn + REACTION_TURNS };
}

export function activeIdeologyReaction(
  baseline: IdeologyShiftBaseline | undefined,
  platform: Position,
  turn: number
): ActiveIdeologyReaction | undefined {
  if (!baseline || turn >= baseline.expiresTurn) return;
  const distance = ideologyDistance(baseline, platform);
  if (!Number.isFinite(distance) || distance < MAJOR_SHIFT_DISTANCE) return;
  return { baseline, platform, turnsRemaining: baseline.expiresTurn - turn };
}

function ideologyDistance(first: Position, second: Position): number {
  return (
    Math.abs(first.economicPosition - second.economicPosition) +
    Math.abs(first.socialPosition - second.socialPosition)
  );
}

export function ideologyReactionVoteWeight(
  reaction: ActiveIdeologyReaction | undefined,
  economicPosition: number,
  socialPosition: number
): number {
  if (!reaction) return 1;
  const voter = { economicPosition, socialPosition };
  const lostFit =
    ideologyDistance(voter, reaction.platform) - ideologyDistance(voter, reaction.baseline);
  const penalty = Math.min(1, Math.max(0, lostFit) / 4) * MAX_PREFERENCE_LOSS;
  return 1 - penalty * Math.min(1, reaction.turnsRemaining / REACTION_TURNS);
}
