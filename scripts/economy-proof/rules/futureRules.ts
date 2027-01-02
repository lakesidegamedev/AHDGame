/**
 * Many possible endings of a set of races, drawn from how past races really moved. Pure.
 *
 * Each turn of voting is a fresh poll of everyone. How polls moved from there to the end
 * in past races is replayed on the races of today: a race moves by itself as one like it
 * did, and a party moves together across its races. Chances are counted from the endings.
 */
import { quantile } from "@/lib/econometrics/rules/statistics";
import type { Race } from "./raceRules";

/** Turns of voting in an ordinary race. Others are called but not learned from. */
export const VOTING_TURNS = 25;
export const ENDINGS = 400;
/** Candidates below sixth place barely matter, so only this many are matched. */
const PLACES = 6;
/** A race is matched with this many past ones, those with the most similar shares. */
const ALIKE = 150;
/** Movement grows with time at about this power, measured over past voting. */
const SPREAD_POWER = 0.6;
/** No chance is given before this many races have finished. */
export const ENOUGH_PAST = 300;

const sum = (values: Iterable<number>) => {
  let all = 0;
  for (const value of values) all += value;
  return all;
};
const mean = (values: readonly number[]) => sum(values) / values.length;

/** A race, or one state of a presidential race, as it stands. */
export interface Contest {
  /** Parties move together across the contests of one group. */
  group: string;
  /** Party of each candidate. */
  party: readonly string[];
  /** Share of the latest votes for each candidate. */
  now: Float64Array;
  /** Votes that will not change. All zero before voting opens. */
  counted: Float64Array;
  /** Votes cast in one turn. */
  each: number;
  /** Turns of voting still to come, and turns until voting opens. */
  left: number;
  wait: number;
}

export const groupOf = (race: Race) => `${race.country}|${race.kind}`;
export const candidatesOf = (race: Race) => [...race.party.keys()].sort();

const votesAt = (race: Race, ids: readonly string[], index: number) =>
  Float64Array.from(ids, (id) => race.standings[index]?.votes.get(id) ?? 0);

/** The race as it stood after some turn of its voting. */
export function contestAt(race: Race, index: number): Contest | null {
  const ids = candidatesOf(race);
  const counted = votesAt(race, ids, index);
  const before = votesAt(race, ids, index - 1);
  const fresh = counted.map((votes, i) => Math.max(0, votes - before[i]));
  const each = sum(fresh);
  if (ids.length < 2 || !(each > 0)) return null;
  return {
    group: groupOf(race),
    party: ids.map((id) => race.party.get(id) ?? "none"),
    now: fresh.map((votes) => votes / each),
    counted,
    each: sum(counted) / (index + 1),
    left: race.endTurn - race.standings[index].turn,
    wait: 0,
  };
}

const order = (shares: Float64Array) =>
  [...shares.keys()].sort((a, b) => shares[b] - shares[a] || a - b).slice(0, PLACES);
const inOrder = (values: Float64Array, places: readonly number[]) =>
  Float64Array.from({ length: PLACES }, (_, i) => (i < places.length ? values[places[i]] : 0));
/** A share near half moves more than one near nothing. */
const sway = (share: number) => Math.sqrt(Math.max(share, 0.01) * (1 - Math.min(share, 0.99)));

const byParty = (party: readonly string[], values: Float64Array) => {
  const sums = new Map<string, number>();
  party.forEach((name, i) => sums.set(name, (sums.get(name) ?? 0) + values[i]));
  return sums;
};

export interface Past {
  /** Turns of voting that were still to come. */
  left: number;
  shares: Float64Array[];
  moves: Float64Array[];
  /** Moves a party made across all its races on one day, in units of sway. */
  swings: number[];
}

const MANY_RACES = 4;
const SMALL_PARTY = 0.05;

/** The last stretch of a longer vote, as if voting had opened there. Null if too short. */
export function lastStretch(race: Race): Race | null {
  const extra = race.standings.length - VOTING_TURNS;
  if (!race.finished || extra < 0) return null;
  const kept = race.standings.slice(extra);
  // A count that skips turns would pass several polls off as one.
  if (kept[kept.length - 1].turn - kept[0].turn !== VOTING_TURNS - 1) return null;
  const before = race.standings[extra - 1]?.votes;
  if (!before) return race;
  const standings = kept.map((row) => ({
    ...row,
    votes: new Map(
      [...row.votes].map(([id, votes]) => [id, Math.max(0, votes - (before.get(id) ?? 0))])
    ),
  }));
  return { ...race, standings };
}

/** What finished races did between one turn of their voting and the end. */
export function learnPast(races: readonly Race[], from: number): Past | null {
  const rows = races.flatMap((race) => {
    if (!race.finished || race.standings.length !== VOTING_TURNS) return [];
    const contest = contestAt(race, from);
    if (!contest) return [];
    const last = votesAt(race, candidatesOf(race), VOTING_TURNS - 1);
    const rest = last.map((votes, i) => Math.max(0, votes - contest.counted[i]));
    const all = sum(rest);
    if (!(all > 0)) return [];
    const move = rest.map((votes, i) => votes / all - contest.now[i]);
    return { ...contest, move, day: `${contest.group}|${race.endTurn}` };
  });
  if (rows.length < ENOUGH_PAST) return null;
  const days = new Map<string, { moves: number[]; sizes: number[] }>();
  for (const { party, now, move, day } of rows) {
    const sizes = byParty(party, now);
    for (const [name, by] of byParty(party, move)) {
      const key = `${day}|${name}`;
      const seen = days.get(key) ?? { moves: [], sizes: [] };
      days.set(key, seen);
      seen.moves.push(by);
      seen.sizes.push(sizes.get(name) ?? 0);
    }
  }
  const swings = new Map<string, number>();
  for (const [key, { moves, sizes }] of days)
    if (moves.length >= MANY_RACES && mean(sizes) > SMALL_PARTY)
      swings.set(key, mean(moves) / sway(mean(sizes)));
  const past: Past = {
    left: VOTING_TURNS - 1 - from,
    shares: [],
    moves: [],
    swings: [...swings.values()],
  };
  for (const { party, now, move, day } of rows) {
    // The party-wide part is drawn separately, so it must not be counted twice.
    const sizes = byParty(party, now);
    const own = move.map((by, i) => {
      const swing = swings.get(`${day}|${party[i]}`);
      const size = sizes.get(party[i]) ?? 0;
      return swing === undefined || size <= 0 ? by : by - (swing * sway(size) * now[i]) / size;
    });
    const places = order(now);
    past.shares.push(inOrder(now, places));
    past.moves.push(inOrder(own, places));
  }
  return past;
}

/** Repeatable chance, so the same question always gets the same answer. */
export function dice(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function alike({ shares }: Past, mine: Float64Array): number[] {
  const far = Float64Array.from(shares, (other) => {
    let gap = 0;
    for (let i = 0; i < PLACES; i++) gap += (other[i] - mine[i]) ** 2;
    return gap;
  });
  return [...far.keys()].sort((a, b) => far[a] - far[b]).slice(0, ALIKE);
}

/** One contest's votes in one ending, with every move stretched by the widening. */
export type Ending = (ending: number, widen: number) => Float64Array;

/** Draws the endings of contests together. They must all stand at the same point. */
export function playOut(
  contests: readonly Contest[],
  past: Past,
  random: () => number,
  endings = ENDINGS
): Ending[] {
  const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)];
  const swings = new Map<string, Float64Array>();
  const swingOf = (key: string) => {
    const drawn =
      swings.get(key) ??
      Float64Array.from({ length: endings }, () =>
        past.swings.length > 0 ? pick(past.swings) * (random() < 0.5 ? -1 : 1) : 0
      );
    swings.set(key, drawn);
    return drawn;
  };
  return contests.map(({ group, party, now, counted, each, left, wait }) => {
    const places = order(now);
    const near = alike(past, inOrder(now, places));
    const moves = Array.from({ length: endings }, () => past.moves[pick(near)]);
    // From now to the middle of the votes to come, here and in the races learned from.
    const reach = ((wait + left / 2) / (past.left / 2)) ** SPREAD_POWER;
    const sizes = byParty(party, now);
    const pull = party.map((name, i) => {
      const size = sizes.get(name) ?? 0;
      return size > 0 ? (sway(size) * now[i]) / size : 0;
    });
    const mine = party.map((name) => swingOf(`${group}|${name}`));
    return (ending, widen) => {
      const by = reach * widen;
      const next = now.map((share, i) => share + by * mine[i][ending] * pull[i]);
      places.forEach((place, i) => (next[place] += by * moves[ending][i]));
      for (let i = 0; i < next.length; i++) next[i] = Math.max(0, next[i]);
      const all = sum(next);
      // A move that wipes out everyone says nothing, so the race stays as it is.
      return next.map((share, i) => counted[i] + (all > 0 ? share / all : now[i]) * each * left);
    };
  });
}

/** Ranges aim to hold this share of real results. */
export const AIM = 0.8;
export const rangeOf = (values: readonly number[]): [number, number] => [
  quantile(values, (1 - AIM) / 2),
  quantile(values, (1 + AIM) / 2),
];

export const WIDENINGS = [1, 1.25, 1.5, 1.75, 2, 2.5] as const;
const USUAL_WIDENING = 1.25;
const ENOUGH_DAYS = 2;

/** One past election day: for each widening, whether each party's vote fell in its range. */
export interface WideningDay {
  day: number;
  held: boolean[][];
}

/** The least widening whose ranges held often enough on days already over. */
export function chooseWidening(days: readonly WideningDay[]): number {
  if (days.length < ENOUGH_DAYS) return USUAL_WIDENING;
  const enough = WIDENINGS.find((_, i) => {
    const held = days.flatMap((day) => day.held[i]);
    return held.length > 0 && held.filter(Boolean).length / held.length >= AIM;
  });
  return enough ?? WIDENINGS[WIDENINGS.length - 1];
}

export interface PartyOdds {
  party: string;
  /** The middle ending and the range. */
  seats: number;
  low: number;
  high: number;
  /** Chance of more seats than anyone else, and of more than half of them. */
  most: number;
  majority: number;
}

/** Each ending gives every party its seats. Seats not being voted on are added to all. */
export function chamberOdds(
  endings: readonly ReadonlyMap<string, number>[],
  staying: ReadonlyMap<string, number> = new Map()
): PartyOdds[] {
  const parties = [
    ...new Set([...staying.keys(), ...endings.flatMap((ending) => [...ending.keys()])]),
  ].sort();
  const seats = endings.map((ending) =>
    parties.map((party) => (ending.get(party) ?? 0) + (staying.get(party) ?? 0))
  );
  const most = parties.map(() => 0);
  const majority = parties.map(() => 0);
  for (const row of seats) {
    const top = Math.max(...row);
    const all = sum(row);
    const first = [...row.keys()].filter((i) => row[i] === top);
    for (const i of first) most[i] += 1 / first.length;
    if (top > all / 2) majority[first[0]]++;
  }
  return parties
    .map((party, i) => {
      const mine = seats.map((row) => row[i]);
      const [low, high] = rangeOf(mine);
      return {
        party,
        seats: Math.round(quantile(mine, 0.5)),
        low: Math.floor(low),
        high: Math.ceil(high),
        most: most[i] / endings.length,
        majority: majority[i] / endings.length,
      };
    })
    .sort((a, b) => b.seats - a.seats || b.most - a.most);
}
