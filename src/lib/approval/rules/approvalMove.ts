/**
 * Why national approval moved since the turn before. The regional average and
 * each national effect are compared between two consecutive snapshots, and
 * whatever the caps and rounding absorbed is named, so the parts add up.
 */
export interface MoveReason {
  label: string;
  delta: number;
  detail: string;
}

export interface TurnMove {
  turn: number;
  total: number;
  reasons: MoveReason[];
}

export interface ApprovalReading {
  approval: number;
  regionalAverage: number;
  effects: readonly { id: string; label: string; effect: number }[];
}

const tenth = (value: number): number => Math.round(value * 10) / 10 || 0;

export function explainApprovalMove(
  turn: number,
  before: ApprovalReading,
  after: ApprovalReading
): TurnMove {
  const total = tenth(after.approval - before.approval);
  const reasons: MoveReason[] = [];
  const add = (label: string, change: number, detail: string) => {
    const delta = tenth(change);
    if (delta !== 0) reasons.push({ label, delta, detail });
  };
  add(
    "Regional conditions",
    after.regionalAverage - before.regionalAverage,
    "Change in the population-weighted average across regions."
  );
  const old = new Map(before.effects.map((effect) => [effect.id, effect]));
  const current = new Set(after.effects.map((effect) => effect.id));
  for (const effect of after.effects) {
    const previous = old.get(effect.id);
    add(
      effect.label,
      effect.effect - (previous?.effect ?? 0),
      previous
        ? `Went from ${tenth(previous.effect)} to ${tenth(effect.effect)}.`
        : "Started this turn."
    );
  }
  for (const effect of before.effects)
    if (!current.has(effect.id)) add(effect.label, -effect.effect, "Ended this turn.");
  add(
    "Limits and rounding",
    total - reasons.reduce((sum, reason) => sum + reason.delta, 0),
    "Good news is capped when many effects stack up, and approval stays between 0 and 100."
  );
  return { turn, total, reasons };
}
