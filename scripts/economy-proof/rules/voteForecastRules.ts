/** Marks forecasts made before voting opened, once the races are decided. Pure. */
import { isSingleSeat, leadingParty, seatsByParty, type Race } from "./raceRules";

export interface KeptCall {
  race: string;
  /** Who was called to come first, and who came first in that seat last time. */
  party: string;
  lastTime: string | null;
  /** Chance given to that party, where the race has one winner. */
  chance?: number;
}

/** The party expected to win most of what is up for election in one chamber. */
export interface KeptChamber {
  country: string;
  kind: string;
  endTurn: number;
  party: string;
  chance: number;
}

export interface KeptForecast {
  madeAt: string;
  turn: number;
  commit: string;
  /** False when it tried a change, so the real game cannot be expected to match it. */
  plain: boolean;
  calls: KeptCall[];
  chambers?: KeptChamber[];
}

export interface ForecastMark {
  /** Turns between the forecast and the result. */
  ahead: string;
  races: number;
  electionDays: number;
  right: number;
  /** How often "the same party wins again" was right on those same races. */
  sameAgain: number;
  /** Average chance given, and how often those calls were right. They should match. */
  said: number | null;
  happened: number | null;
  /** The same for the party expected to win most of a chamber. */
  chambers: number;
  chambersSaid: number | null;
  chambersHappened: number | null;
  grade: "beats the same party again" | "no better than the same party again" | "too few elections";
}

const SPANS = [24, 48, 96, 192];
const spanOf = (ahead: number) => SPANS.find((edge) => ahead <= edge) ?? Infinity;
const average = (values: readonly number[]) =>
  values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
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

interface Mark {
  span: number;
  day: number;
  said?: number;
  right: boolean;
}

/** Races or seats won by each party among those a chamber decided on one day. */
function wonBy(races: readonly Race[], endTurn: number): Map<string, number> {
  const won = seatsByParty(races, endTurn);
  for (const race of races.filter(isSingleSeat)) {
    const party = leadingParty(race) ?? "none";
    won.set(party, (won.get(party) ?? 0) + 1);
  }
  return won;
}

function markChambers(
  forecasts: readonly KeptForecast[],
  finished: readonly Race[]
): Map<string, Mark> {
  const rows = new Map<string, Mark>();
  for (const { turn, chambers = [] } of forecasts)
    for (const { country, kind, endTurn, party, chance } of chambers) {
      const races = finished.filter(
        (race) => race.country === country && race.kind === kind && race.endTurn === endTurn
      );
      if (races.length === 0 || endTurn <= turn) continue;
      const won = wonBy(races, endTurn);
      const span = spanOf(endTurn - turn);
      const right = won.get(party) === Math.max(...won.values());
      rows.set(`${country}|${kind}|${endTurn}|${span}`, {
        span,
        day: endTurn,
        said: chance,
        right,
      });
    }
  return rows;
}

export function markForecasts(
  forecasts: readonly KeptForecast[],
  races: readonly Race[]
): ForecastMark[] {
  const finished = races.filter((race) => race.finished);
  const over = new Map(finished.map((race) => [race.id, race]));
  const plain = forecasts.filter((one) => one.plain);
  const chambers = markChambers(plain, finished);
  // One forecast a race and distance: many from the same day are one piece of evidence.
  const rows = new Map<string, Mark & { again: boolean }>();
  for (const forecast of plain)
    for (const call of forecast.calls) {
      const race = over.get(call.race);
      if (!race || call.lastTime === null || race.endTurn <= forecast.turn) continue;
      const span = spanOf(race.endTurn - forecast.turn);
      const actual = leadingParty(race);
      rows.set(`${race.id}|${span}`, {
        span,
        day: race.endTurn,
        said: call.chance,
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
    const judged = mine.filter((row) => row.said !== undefined);
    const held = [...chambers.values()].filter((row) => row.span === span);
    const from = i === 0 ? 1 : SPANS[i - 1] + 1;
    return {
      ahead: Number.isFinite(span) ? `${from} to ${span}` : `${from} or more`,
      races: mine.length,
      electionDays,
      right,
      sameAgain,
      said: average(judged.map((row) => row.said ?? 0)),
      happened: average(judged.map((row) => Number(row.right))),
      chambers: held.length,
      chambersSaid: average(held.map((row) => row.said ?? 0)),
      chambersHappened: average(held.map((row) => Number(row.right))),
      grade:
        electionDays < ENOUGH_DAYS
          ? "too few elections"
          : right > sameAgain
            ? "beats the same party again"
            : "no better than the same party again",
    };
  });
}
