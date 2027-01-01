/** Marks forecasts made before voting opened, once the races are decided. Pure. */
import { leadingParty, type Race } from "./raceRules";

export interface KeptCall {
  race: string;
  /** Who was called to come first, and who came first in that seat last time. */
  party: string;
  lastTime: string | null;
}

export interface KeptForecast {
  madeAt: string;
  turn: number;
  commit: string;
  /** False when it tried a change, so the real game cannot be expected to match it. */
  plain: boolean;
  calls: KeptCall[];
}

export interface ForecastMark {
  /** Turns between the forecast and the result. */
  ahead: string;
  races: number;
  electionDays: number;
  right: number;
  /** How often "the same party wins again" was right on those same races. */
  sameAgain: number;
  grade: "beats the same party again" | "no better than the same party again" | "too few elections";
}

const SPANS = [24, 48, 96, 192];
/** Races decided on one day rise and fall together, so days count as evidence, not races. */
export const ENOUGH_DAYS = 5;

/** The party that came first in each seat at the last election before a turn. */
export function lastWinners(races: readonly Race[], turn: number): Map<string, string> {
  const winners = new Map<string, string>();
  for (const race of [...races].sort((a, b) => a.endTurn - b.endTurn)) {
    const party = race.finished && race.endTurn <= turn ? leadingParty(race) : null;
    if (party !== null) winners.set(race.seat, party);
  }
  return winners;
}

export function markForecasts(
  forecasts: readonly KeptForecast[],
  races: readonly Race[]
): ForecastMark[] {
  const over = new Map(races.filter((race) => race.finished).map((race) => [race.id, race]));
  // One forecast a race and distance: many from the same day are one piece of evidence.
  const rows = new Map<string, { span: number; day: number; right: boolean; again: boolean }>();
  for (const forecast of forecasts.filter((one) => one.plain))
    for (const call of forecast.calls) {
      const race = over.get(call.race);
      if (!race || call.lastTime === null || race.endTurn <= forecast.turn) continue;
      const ahead = race.endTurn - forecast.turn;
      const span = SPANS.find((edge) => ahead <= edge) ?? Infinity;
      const actual = leadingParty(race);
      rows.set(`${race.id}|${span}`, {
        span,
        day: race.endTurn,
        right: call.party === actual,
        again: call.lastTime === actual,
      });
    }
  return [...SPANS, Infinity].flatMap((span, i) => {
    const mine = [...rows.values()].filter((row) => row.span === span);
    if (mine.length === 0) return [];
    const share = (pick: (row: (typeof mine)[number]) => boolean) =>
      mine.filter(pick).length / mine.length;
    const electionDays = new Set(mine.map((row) => row.day)).size;
    const right = share((row) => row.right);
    const sameAgain = share((row) => row.again);
    const from = i === 0 ? 1 : SPANS[i - 1] + 1;
    return {
      ahead: Number.isFinite(span) ? `${from} to ${span}` : `${from} or more`,
      races: mine.length,
      electionDays,
      right,
      sameAgain,
      grade:
        electionDays < ENOUGH_DAYS
          ? "too few elections"
          : right > sameAgain
            ? "beats the same party again"
            : "no better than the same party again",
    };
  });
}
