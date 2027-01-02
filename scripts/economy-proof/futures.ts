/** Endings of real races: the game's own seat rules, and how past endings compared. */
import path from "node:path";
import type { ElectionMethod } from "@/lib/constants/countries";
import { seatEstimateForVoteTotals } from "@/lib/elections/snapshotSeats";
import {
  AIM,
  candidatesOf,
  chamberOdds,
  chooseWidening,
  contestAt,
  dice,
  ENDINGS,
  groupOf,
  lastStretch,
  learnPast,
  playOut,
  rangeOf,
  VOTING_TURNS,
  WIDENINGS,
  type Contest,
  type Ending,
  type WideningDay,
} from "./rules/futureRules";
import { isSingleSeat, winnerOf, type Race } from "./rules/raceRules";
import { runRows } from "./statistics";
import { HOME, readJson, writeJson } from "./store";

export interface SeatRule {
  seats: number;
  method?: ElectionMethod;
}

export async function readSeatRules(): Promise<Map<string, SeatRule>> {
  const { rows } = await runRows("SELECT id, totalSeats, allocationMethod FROM elections");
  return new Map(
    rows.map(([id, seats, method]) => [
      String(id),
      { seats: Number(seats), method: (method as ElectionMethod | null) ?? undefined },
    ])
  );
}

const add = (to: Map<string, number>, key: string, by: number) =>
  to.set(key, (to.get(key) ?? 0) + by);

/** Seats by party for a count, from the game's own rule. */
export function seatsFor(race: Race, { seats, method }: SeatRule, votes: Float64Array) {
  const given = seatEstimateForVoteTotals(
    race.kind,
    race.region,
    seats,
    Object.fromEntries(candidatesOf(race).map((id, i) => [id, votes[i]])),
    { [race.region]: seats },
    Object.fromEntries(race.party),
    race.country,
    method
  );
  const won = new Map<string, number>();
  for (const [id, count] of Object.entries(given ?? {}))
    add(won, race.party.get(id) ?? "none", count);
  return won;
}

/** Seats by party as the game counts them at the latest turn of voting. */
export function seatsNow(race: Race): Map<string, number> {
  const won = new Map<string, number>();
  for (const [id, count] of race.standings.at(-1)?.seats ?? [])
    add(won, race.party.get(id) ?? "none", count);
  return won;
}

/** Whether the seat rule gives what the game itself gave for the latest count. */
export function ruleHolds(race: Race, rule: SeatRule): boolean {
  const last = race.standings.at(-1);
  const votes = Float64Array.from(candidatesOf(race), (id) => last?.votes.get(id) ?? 0);
  const mine = seatsFor(race, rule, votes);
  const game = seatsNow(race);
  return [...new Set([...mine.keys(), ...game.keys()])].every(
    (party) => mine.get(party) === game.get(party)
  );
}

const firstOf = (values: Float64Array) =>
  values.reduce((best, value, i) => (value > values[best] ? i : best), 0);

/** Races won, or seats, by party in each ending. Seats stay as they are without a rule. */
export function endingsOf(
  races: readonly { race: Race; ending: Ending; widen: number }[],
  rules: ReadonlyMap<string, SeatRule>
): Map<string, number>[] {
  return Array.from({ length: ENDINGS }, (_, index) => {
    const seats = new Map<string, number>();
    for (const { race, ending, widen } of races) {
      const votes = ending(index, widen);
      const rule = rules.get(race.id);
      if (isSingleSeat(race))
        add(seats, race.party.get(candidatesOf(race)[firstOf(votes)]) ?? "none", 1);
      else
        for (const [party, count] of rule ? seatsFor(race, rule, votes) : seatsNow(race))
          add(seats, party, count);
    }
    return seats;
  });
}

/** How often each candidate finishes first. */
export function winsOf(race: Race, ending: Ending, widen: number): Map<string, number> {
  const ids = candidatesOf(race);
  const wins = new Map<string, number>();
  for (let index = 0; index < ENDINGS; index++) add(wins, ids[firstOf(ending(index, widen))], 1);
  return new Map([...wins].map(([id, count]) => [id, count / ENDINGS]));
}

interface Said {
  day: number;
  said: number;
  right: boolean;
}

interface FromMarks {
  /** Turns of voting done when the forecasts were made, less one. */
  from: number;
  /** The widening to use now. */
  widen: number;
  winners: Said[];
  biggest: Said[];
  seatRanges: { held: boolean; width: number }[];
}

interface FutureMarks {
  /** Changes when more races finish. */
  key: string;
  marks: FromMarks[];
}

/** Points in the voting to replay from. Live races use the latest one they have passed. */
const STARTS = [0, 8, 16] as const;
const FILE = path.join(HOME, "futures.json");
/** Raise when the method changes, so old marks are not shown for a new method. */
const METHOD = 2;
/** Results are known only after the day is over, so the learning stops a day before. */
const DAY = 24;
const SMALL_CHAMBER = 8;
const SIZEABLE = 0.1;
const SMALL_VOTE = 0.05;
const FEW_RACES = 4;

const groupBy = <T>(rows: readonly T[], key: (row: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const name = key(row);
    const group = groups.get(name);
    if (group) group.push(row);
    else groups.set(name, [row]);
  }
  return [...groups.values()];
};

interface Played {
  race: Race;
  contest: Contest;
  ending: Ending;
}

/** Fewer endings are enough to judge a range than to state one. */
const TRIAL_ENDINGS = 200;

/** Whether each sizeable party's share of a chamber's votes fell in its range. */
function rangesHeld(played: readonly Played[], widen: number): boolean[] {
  return groupBy(played, ({ contest }) => contest.group).flatMap((group) => {
    if (group.length < FEW_RACES) return [];
    const shares = (votes: (one: Played) => Float64Array) => {
      const parties = new Map<string, number>();
      let all = 0;
      for (const one of group)
        votes(one).forEach((count, i) => {
          all += count;
          add(parties, one.contest.party[i], count);
        });
      return new Map([...parties].map(([party, count]) => [party, count / all]));
    };
    const drawn = Array.from({ length: TRIAL_ENDINGS }, (_, index) =>
      shares(({ ending }) => ending(index, widen))
    );
    const actual = shares(({ race }) => {
      const last = race.standings[race.standings.length - 1].votes;
      return Float64Array.from(candidatesOf(race), (id) => last.get(id) ?? 0);
    });
    return [...actual].flatMap(([party, share]) => {
      if (share < SMALL_VOTE) return [];
      const [low, high] = rangeOf(drawn.map((one) => one.get(party) ?? 0));
      return share >= low && share <= high;
    });
  });
}

function replayFrom(
  from: number,
  races: readonly Race[],
  library: readonly Race[],
  rules: ReadonlyMap<string, SeatRule>
) {
  const marks: FromMarks = { from, widen: 1, winners: [], biggest: [], seatRanges: [] };
  const tried: WideningDay[] = [];
  const days = [...new Set(races.map((race) => race.endTurn))].sort((a, b) => a - b);
  for (const day of days) {
    const past = learnPast(
      library.filter((race) => race.endTurn <= day - DAY),
      from
    );
    if (!past) continue;
    const today = races.flatMap((race) => {
      const contest = race.endTurn === day ? contestAt(race, from) : null;
      return contest ? [{ race, contest }] : [];
    });
    const endings = playOut(
      today.map(({ contest }) => contest),
      past,
      dice(day)
    );
    const played = today.map((one, i): Played => ({ ...one, ending: endings[i] }));
    const widen = chooseWidening(tried.filter((one) => one.day <= day - DAY));
    tried.push({ day, held: WIDENINGS.map((by) => rangesHeld(played, by)) });
    for (const { race, ending } of played) {
      if (!isSingleSeat(race)) continue;
      const [[id, said]] = [...winsOf(race, ending, widen)].sort((a, b) => b[1] - a[1]);
      marks.winners.push({ day, said, right: id === winnerOf(race) });
    }
    for (const group of groupBy(played, ({ race }) => groupOf(race))) {
      const actual = new Map<string, number>();
      for (const { race } of group) {
        if (isSingleSeat(race)) add(actual, race.party.get(winnerOf(race) ?? "") ?? "none", 1);
        else for (const [party, count] of seatsNow(race)) add(actual, party, count);
      }
      const all = [...actual.values()].reduce((a, b) => a + b, 0);
      if (all < SMALL_CHAMBER) continue;
      const odds = chamberOdds(
        endingsOf(
          group.map((one) => ({ ...one, widen })),
          rules
        )
      );
      const favourite = odds.reduce((best, one) => (one.most > best.most ? one : best));
      const top = Math.max(...actual.values());
      marks.biggest.push({
        day,
        said: favourite.most,
        right: actual.get(favourite.party) === top,
      });
      for (const { party, seats, low, high } of odds) {
        const count = actual.get(party) ?? 0;
        if (Math.max(seats, count) / all >= SIZEABLE)
          marks.seatRanges.push({ held: count >= low && count <= high, width: (high - low) / all });
      }
    }
  }
  marks.widen = chooseWidening(tried);
  return marks;
}

/** All races worth learning from, here and in worlds that are over. */
export const libraryOf = (...races: readonly Race[][]) =>
  races.flat().flatMap((race) => lastStretch(race) ?? []);

/** Every past election day, forecast from what was known then. Kept until more races end. */
export function replayFutures(
  races: readonly Race[],
  library: readonly Race[],
  rules: ReadonlyMap<string, SeatRule>
): FromMarks[] {
  const usable = races.filter((race) => race.finished && race.standings.length === VOTING_TURNS);
  const key = `${METHOD}|${library.length}|${usable.length}|${Math.max(0, ...usable.map((race) => race.endTurn))}`;
  const kept = readJson<FutureMarks>(FILE);
  if (kept?.key === key) return kept.marks;
  const marks = STARTS.map((from) => replayFrom(from, usable, library, rules));
  writeJson(FILE, { key, marks } satisfies FutureMarks);
  return marks;
}

export const widenAt = (marks: readonly FromMarks[], from: number) =>
  marks.findLast((mark) => mark.from <= from)?.widen ?? marks[0].widen;

const percent = (value: number) => Number((value * 100).toFixed(1));
const mean = (values: readonly number[]) =>
  values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0;
const EDGES = [0, 0.6, 0.8, 0.95, 1.01];

function saidAndHappened(rows: readonly Said[]) {
  return {
    rightPercent: percent(mean(rows.map((row) => Number(row.right)))),
    saidPercent: percent(mean(rows.map((row) => row.said))),
    called: rows.length,
    electionDays: new Set(rows.map((row) => row.day)).size,
    whenItSaid: EDGES.slice(1).flatMap((top, i) => {
      const mine = rows.filter((row) => row.said >= EDGES[i] && row.said < top);
      if (mine.length === 0) return [];
      return {
        saidPercent: percent(mean(mine.map((row) => row.said))),
        happenedPercent: percent(mean(mine.map((row) => Number(row.right)))),
        called: mine.length,
      };
    }),
  };
}

export const futureMarks = (marks: readonly FromMarks[]) =>
  marks.map(({ from, winners, biggest, seatRanges }) => ({
    votingTurnsLeft: VOTING_TURNS - 1 - from,
    singleWinnerRaces: saidAndHappened(winners),
    biggestParty: saidAndHappened(biggest),
    seatRanges: {
      aimPercent: percent(AIM),
      heldPercent: percent(mean(seatRanges.map((row) => Number(row.held)))),
      usualWidthPercentOfSeats: percent(mean(seatRanges.map((row) => row.width))),
      ranges: seatRanges.length,
    },
  }));
