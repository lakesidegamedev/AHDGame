/**
 * Who wins a race that is already being voted on, with odds taken from finished races.
 * Pure.
 *
 * The votes still to come are assumed to fall as they have lately. The chance that the
 * leader holds on is how often a lead of that size held at the same point of past races.
 */
import { quantile } from "@/lib/econometrics/rules/statistics";

export interface Standing {
  turn: number;
  votes: ReadonlyMap<string, number>;
  seats: ReadonlyMap<string, number>;
}

export interface Race {
  id: string;
  country: string;
  kind: string;
  region: string;
  /** The same from one election to the next. */
  seat: string;
  endTurn: number;
  finished: boolean;
  party: ReadonlyMap<string, string>;
  /** One for each turn of voting, oldest first. */
  standings: readonly Standing[];
}

export interface RaceCall {
  race: Race;
  turn: number;
  /** Share of the voting already done, from 0 to 1. */
  done: number;
  leader: string;
  second: string;
  /** Expected final share of the vote for everyone running. */
  shares: ReadonlyMap<string, number>;
  /** Expected final gap between the first two, as a share of the vote. */
  lead: number;
}

/** Turns of recent voting that stand for the votes still to come. */
const RECENT = 4;

export const sharesOf = (votes: ReadonlyMap<string, number>): Map<string, number> => {
  const all = [...votes.values()].reduce((sum, count) => sum + count, 0);
  return new Map([...votes].map(([id, count]) => [id, all > 0 ? count / all : 0]));
};

const ranked = (shares: ReadonlyMap<string, number>) =>
  [...shares].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([id]) => id);

export const winnerOf = (race: Race): string | undefined => {
  const last = race.standings.at(-1);
  return race.finished && last ? ranked(last.votes)[0] : undefined;
};

/** The call as it stood at one turn of voting. Null before two candidates have votes. */
export function callRace(race: Race, index = race.standings.length - 1): RaceCall | null {
  const now = race.standings[index];
  const earlier = race.standings[Math.max(0, index - RECENT)];
  if (!now || [...now.votes.values()].filter((count) => count > 0).length < 2) return null;
  const left = Math.max(0, race.endTurn - now.turn);
  const span = now.turn - earlier.turn;
  const expected = new Map(
    [...now.votes].map(([id, count]) => {
      const lately = span > 0 ? Math.max(0, count - (earlier.votes.get(id) ?? 0)) / span : 0;
      return [id, count + lately * left];
    })
  );
  const shares = sharesOf(expected);
  const [leader, second] = ranked(shares);
  const first = race.standings[0].turn;
  return {
    race,
    turn: now.turn,
    done: Math.min(1, (now.turn - first + 1) / (race.endTurn - first + 1)),
    leader,
    second,
    shares,
    lead: (shares.get(leader) ?? 0) - (shares.get(second) ?? 0),
  };
}

const DONE_STEPS = [0.1, 0.2, 0.3, 0.45, 0.6, 0.75, 0.9];
const LEAD_STEPS = [0.005, 0.01, 0.02, 0.035, 0.05, 0.08, 0.12, 0.2, 0.35];
const step = (steps: readonly number[], value: number) =>
  steps.filter((edge) => value >= edge).length;

/** Past races this many count as much as all races with a lead of that size. */
const BORROWED = 20;
/** No chance is given before this many races have finished. */
export const ENOUGH_RACES = 100;

/** How often leads have held. Each race counts once in each cell, however long it sat there. */
export class LeadRecord {
  private cells = new Map<string, { held: number; races: number }>();
  races = 0;

  add(race: Race) {
    const winner = winnerOf(race);
    if (!winner) return;
    const seen = new Map<string, boolean[]>();
    for (let index = 1; index < race.standings.length - 1; index++) {
      const call = callRace(race, index);
      if (!call) continue;
      const key = `${step(DONE_STEPS, call.done)}|${step(LEAD_STEPS, call.lead)}`;
      seen.set(key, [...(seen.get(key) ?? []), call.leader === winner]);
    }
    if (seen.size === 0) return;
    this.races++;
    for (const [key, calls] of seen) {
      const held = calls.filter(Boolean).length / calls.length;
      for (const name of [key, `any|${key.split("|")[1]}`]) {
        const cell = this.cells.get(name) ?? { held: 0, races: 0 };
        this.cells.set(name, { held: cell.held + held, races: cell.races + 1 });
      }
    }
  }

  /** Chance that the expected leader finishes first, or null with too little history. */
  chance({ done, lead, shares }: Pick<RaceCall, "done" | "lead" | "shares">): number | null {
    if (this.races < ENOUGH_RACES) return null;
    const row = step(LEAD_STEPS, lead);
    const any = this.cells.get(`any|${row}`) ?? { held: 0, races: 0 };
    const cell = this.cells.get(`${step(DONE_STEPS, done)}|${row}`) ?? { held: 0, races: 0 };
    const usual = (any.held + 1) / (any.races + 2);
    const held = (cell.held + BORROWED * usual) / (cell.races + BORROWED);
    // Of two people, the one ahead is never the less likely.
    return shares.size === 2 ? Math.max(0.5, held) : held;
  }
}

export interface GradedCall {
  race: string;
  turn: number;
  endTurn: number;
  done: number;
  chance: number;
  right: boolean;
  /** Average distance from the final share, for this call and for the count as it stood. */
  miss: number;
  still: number;
}

const gap = (guess: ReadonlyMap<string, number>, actual: ReadonlyMap<string, number>) => {
  const ids = new Set([...guess.keys(), ...actual.keys()]);
  let sum = 0;
  for (const id of ids) sum += Math.abs((guess.get(id) ?? 0) - (actual.get(id) ?? 0));
  return sum / ids.size;
};

/** Replays every finished race in order of time. Each call knows only races already over. */
export function replayRaces(races: readonly Race[]): GradedCall[] {
  const finished = races
    .filter((race) => winnerOf(race) !== undefined)
    .sort((a, b) => a.endTurn - b.endTurn);
  const calls = finished
    .flatMap((race) => race.standings.slice(1, -1).map((_, index) => callRace(race, index + 1)))
    .filter((call) => call !== null)
    .sort((a, b) => a.turn - b.turn);
  const record = new LeadRecord();
  const graded: GradedCall[] = [];
  let next = 0;
  for (const call of calls) {
    while (next < finished.length && finished[next].endTurn <= call.turn)
      record.add(finished[next++]);
    const chance = record.chance(call);
    if (chance === null) continue;
    const { race } = call;
    const actual = sharesOf(race.standings[race.standings.length - 1].votes);
    const now = race.standings.find((row) => row.turn === call.turn);
    graded.push({
      race: race.id,
      turn: call.turn,
      endTurn: race.endTurn,
      done: call.done,
      chance,
      right: call.leader === winnerOf(race),
      miss: gap(call.shares, actual),
      still: gap(sharesOf(now?.votes ?? new Map()), actual),
    });
  }
  return graded;
}

export interface OddsCheck {
  said: number;
  happened: number;
  calls: number;
  races: number;
  electionDays: number;
}

const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/** Whether the odds mean what they say: of the calls given 80%, did 80% come true? */
export function checkOdds(calls: readonly GradedCall[]): OddsCheck[] {
  const edges = [0.6, 0.7, 0.8, 0.9, 0.95, 0.98];
  return [...edges, 1].flatMap((_, group) => {
    const mine = calls.filter((call) => step(edges, call.chance) === group);
    if (mine.length === 0) return [];
    return {
      said: mean(mine.map((call) => call.chance)),
      happened: mean(mine.map((call) => Number(call.right))),
      calls: mine.length,
      races: new Set(mine.map((call) => call.race)).size,
      electionDays: new Set(mine.map((call) => call.endTurn)).size,
    };
  });
}

/** Several seats are shared out by party, so finishing first in one settles little. */
export const isSingleSeat = (race: Race) => (race.standings.at(-1)?.seats.size ?? 0) === 0;

/** The party that came first, by seats where there are several. */
export function leadingParty(race: Race): string | null {
  const last = race.standings.at(-1);
  if (!last) return null;
  const totals = new Map<string, number>();
  for (const [id, count] of isSingleSeat(race) ? last.votes : last.seats)
    if (isSingleSeat(race)) totals.set(id, count);
    else {
      const party = race.party.get(id) ?? "none";
      totals.set(party, (totals.get(party) ?? 0) + count);
    }
  const first = ranked(totals)[0];
  if (first === undefined) return null;
  return isSingleSeat(race) ? (race.party.get(first) ?? "none") : first;
}

/** Seats by party, added over races of one kind decided on one day. */
export function seatsByParty(races: readonly Race[], turn: number): Map<string, number> {
  const total = new Map<string, number>();
  for (const race of races) {
    const standing = race.standings.findLast((row) => row.turn <= turn);
    for (const [id, seats] of standing?.seats ?? []) {
      const party = race.party.get(id) ?? "unknown";
      total.set(party, (total.get(party) ?? 0) + seats);
    }
  }
  return total;
}

export interface SeatMiss {
  done: number;
  /** Half, and nine in ten, totals of sizeable parties ended within this share of all seats. */
  usual: number;
  nineInTen: number;
  /** How often the biggest party at that point was still the biggest at the end. */
  biggestHeld: number;
  chambers: number;
}

/** Parties below this share of the seats barely move, and would flatter the average. */
const SIZEABLE = 0.1;

export function groupChambers(races: readonly Race[]): Race[][] {
  const groups = new Map<string, Race[]>();
  for (const race of races) {
    if (isSingleSeat(race)) continue;
    const key = `${race.country}|${race.kind}|${race.endTurn}`;
    groups.set(key, [...(groups.get(key) ?? []), race]);
  }
  return [...groups.values()];
}

const biggest = (seats: ReadonlyMap<string, number>) => ranked(seats)[0];

/** How far party totals moved between a point in the voting and the end. */
export function seatMisses(races: readonly Race[]): SeatMiss[] {
  const chambers = groupChambers(races.filter((race) => race.finished));
  return [0.1, 0.25, 0.5, 0.75].flatMap((done) => {
    const misses: number[] = [];
    const held: boolean[] = [];
    for (const group of chambers) {
      const first = Math.max(...group.map((race) => race.standings[0].turn));
      const end = group[0].endTurn;
      if (end - first < 4) continue;
      const then = seatsByParty(group, Math.round(first + done * (end - first)));
      const actual = seatsByParty(group, end);
      const all = [...actual.values()].reduce((sum, seats) => sum + seats, 0);
      if (!(all > 0) || then.size === 0) continue;
      held.push(biggest(then) === biggest(actual));
      for (const party of new Set([...then.keys(), ...actual.keys()])) {
        const before = (then.get(party) ?? 0) / all;
        const after = (actual.get(party) ?? 0) / all;
        if (Math.max(before, after) >= SIZEABLE) misses.push(Math.abs(before - after));
      }
    }
    if (held.length === 0) return [];
    return {
      done,
      usual: quantile(misses, 0.5),
      nineInTen: quantile(misses, 0.9),
      biggestHeld: held.filter(Boolean).length / held.length,
      chambers: held.length,
    };
  });
}
