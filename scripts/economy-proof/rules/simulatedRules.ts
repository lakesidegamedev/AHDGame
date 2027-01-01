/** Marks a simulated world against the real one that had the same opening. */
import type { Track } from "./outlookRules";

/** Turns after the opening before figures are worth comparing, and the look back for "goes on as it was". */
export const SETTLING = 24;
export const SIMULATED_AHEAD = [24, 72] as const;
/** Openings further apart than this, in logs, are different worlds. */
const SAME_OPENING = 0.01;

export interface SimulatedScore {
  ahead: number;
  /** Average miss as a share of the miss from guessing no change. */
  simulated: number;
  /** The same for guessing that the last day's growth goes on. */
  growthGoesOn: number;
  /** Share of forecasts nearer than guessing no change. */
  won: number;
  /** Starting turns that share no turns. */
  separate: number;
  followed: number;
}

const pairsOf = (real: readonly Track[], simulated: readonly Track[]) => {
  const byWho = new Map(simulated.map((track) => [track.who, track.values]));
  return real.flatMap(({ who, values }) => {
    const other = byWho.get(who);
    return other ? [{ real: values, simulated: other }] : [];
  });
};

/** True when most countries began at the same level. */
export function sameOpening(real: readonly Track[], simulated: readonly Track[]): boolean {
  const close = pairsOf(real, simulated).flatMap(({ real: a, simulated: b }) => {
    const turn = a.findIndex((value, at) => Number.isFinite(value) && Number.isFinite(b[at]));
    return turn < 0 ? [] : [Math.abs(a[turn] - b[turn]) <= SAME_OPENING];
  });
  return close.length > 0 && close.filter(Boolean).length > close.length / 2;
}

/** Takes the simulated move over the same turns as the forecast of the real one. */
export function scoreSimulated(
  real: readonly Track[],
  simulated: readonly Track[],
  ahead: number
): SimulatedScore | null {
  const pairs = pairsOf(real, simulated);
  const missed = { simulated: 0, growthGoesOn: 0, still: 0 };
  let won = 0;
  let count = 0;
  let last = 0;
  let first = Infinity;
  for (const { real: a, simulated: b } of pairs)
    for (let from = SETTLING; from + ahead < Math.min(a.length, b.length); from++) {
      const moved = a[from + ahead] - a[from];
      const said = b[from + ahead] - b[from];
      const going = ((a[from] - a[from - SETTLING]) * ahead) / SETTLING;
      if (![moved, said, going].every(Number.isFinite)) continue;
      missed.simulated += Math.abs(moved - said);
      missed.growthGoesOn += Math.abs(moved - going);
      missed.still += Math.abs(moved);
      if (Math.abs(moved - said) < Math.abs(moved)) won++;
      count++;
      first = Math.min(first, from);
      last = Math.max(last, from);
    }
  if (count === 0 || missed.still === 0) return null;
  return {
    ahead,
    simulated: missed.simulated / missed.still,
    growthGoesOn: missed.growthGoesOn / missed.still,
    won: won / count,
    separate: 1 + Math.floor((last - first) / ahead),
    followed: pairs.length,
  };
}
