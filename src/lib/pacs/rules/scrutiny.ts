export interface ScrutinyAppearance {
  scrutiny: number;
  restrictedUntilTurn: number | null;
}

export function applyScrutinyIncrease(current: number, delta: number): number {
  const base = Number.isFinite(current) ? current : 0;
  const add = Number.isFinite(delta) && delta > 0 ? delta : 0;
  return Math.max(0, Math.min(100, base + add));
}

export function scrutinyAppearanceAfterAction(
  current: number,
  delta: number,
  threshold: number,
  currentTurn: number,
  restrictionTurns: number
): ScrutinyAppearance {
  const scrutiny = applyScrutinyIncrease(current, delta);
  if (scrutiny >= threshold) {
    return {
      scrutiny,
      restrictedUntilTurn: currentTurn + Math.max(0, Math.floor(restrictionTurns)),
    };
  }
  return { scrutiny, restrictedUntilTurn: null };
}

export function decayScrutiny(current: number, perTurn: number): number {
  const base = Number.isFinite(current) ? current : 0;
  const decay = Number.isFinite(perTurn) && perTurn > 0 ? perTurn : 0;
  return Math.max(0, Math.min(100, base - decay));
}

export function isRestrictedAtTurn(restrictedUntilTurn: number | null | undefined, turn: number) {
  return typeof restrictedUntilTurn === "number" && Number.isFinite(restrictedUntilTurn)
    ? turn < restrictedUntilTurn
    : false;
}
