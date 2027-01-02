/**
 * Where a figure is likely to be days or weeks from now. Pure.
 *
 * A figure may lean two ways: on with its own recent growth, or back to its usual level.
 * Which way, and how far, is learned for each kind of figure and each distance from every
 * country or good together. A second forecast, read from all the other figures, may be
 * averaged with it. Everything is learned only from turns already over, in replays too.
 */
import { quantile } from "@/lib/econometrics/rules/statistics";
import { ENOUGH_SEPARATE, LEAST_WON, MOST_RATIO, separateStarts } from "./scoreboardRules";

/** Turns ahead. One turn is an hour, so these are a day, three days, a week and two weeks. */
export const AHEAD = [24, 72, 168, 336] as const;
const LOOK_BACK = [24, 72, 168] as const;
const PARTS = [0.25, 0.5, 0.75, 1] as const;
const LEARN_EVERY = 12;
const START_EVERY = 24;
/** Turns of history before the first lesson and the first replay. */
const FIRST_LESSON = 48;
const FIRST_START = 144;
const LEAST_LESSONS = 3;
/** A lean has to beat staying put by this much before it is used at all. */
const WORTH_IT = 0.97;
/** A figure written less often than every turn is carried forward at most this long. */
const MOST_GAP = 30;

export interface Track {
  who: string;
  /** By turn, with NaN where nothing is known. Index 0 is turn 0. */
  values: Float64Array;
  /** The usual level up to a turn, kept once worked out. */
  usual: Map<number, number>;
}

/** Amounts are kept as natural logs, so moves are proportional. Rates are kept as they are. */
export type Scale = "amount" | "rate";

export function trackOf(
  who: string,
  rows: readonly { turn: number; value: number }[],
  last: number,
  scale: Scale
): Track {
  const values = new Float64Array(last + 1).fill(NaN);
  for (const { turn, value } of rows)
    if (turn <= last && Number.isFinite(value))
      values[turn] = scale === "rate" ? value : value > 0 ? Math.log(value) : NaN;
  for (let turn = 0, known = -Infinity; turn <= last; turn++)
    if (Number.isFinite(values[turn])) known = turn;
    else if (turn - known <= MOST_GAP) values[turn] = values[turn - 1];
  return { who, values, usual: new Map() };
}

const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

function usualLevel({ values, usual }: Track, turn: number): number {
  const kept = usual.get(turn);
  if (kept !== undefined) return kept;
  const past = [...values.subarray(0, turn + 1)].filter(Number.isFinite);
  const level = past.length > 0 ? quantile(past, 0.5) : NaN;
  usual.set(turn, level);
  return level;
}

/** How far each lean would move the figure by then. The first is back to its usual level. */
function leans(track: Track, turn: number, ahead: number): number[] {
  const now = track.values[turn];
  return [
    usualLevel(track, turn) - now,
    ...LOOK_BACK.map((back) =>
      turn - back >= 0 ? ((now - track.values[turn - back]) * ahead) / back : NaN
    ),
  ];
}

export interface Method {
  /** Zero is the usual level, then growth over each look back. Minus one stays put. */
  lean: number;
  part: number;
}
const STAY: Method = { lean: -1, part: 0 };
const METHODS: Method[] = [0, 1, 2, 3].flatMap((lean) => PARTS.map((part) => ({ lean, part })));

/** The turns a teacher stands at: every past start, and the newest turn. */
export function standingAt(last: number): number[] {
  const turns: number[] = [];
  for (let turn = FIRST_START; turn < last; turn += START_EVERY) turns.push(turn);
  return [...turns, last];
}

interface Lesson {
  turn: number;
  /** Average miss of each method, and of staying put, on the same figures. */
  misses: { miss: number; still: number }[];
  /** Signed misses, for ranges. The last entry is staying put. */
  errors: number[][];
}

function lessonAt(tracks: readonly Track[], turn: number, ahead: number): Lesson {
  const misses = METHODS.map(() => ({ miss: [] as number[], still: [] as number[] }));
  const errors: number[][] = [...METHODS, STAY].map(() => []);
  for (const track of tracks) {
    const moved = track.values[turn + ahead] - track.values[turn];
    if (!Number.isFinite(moved)) continue;
    errors[METHODS.length].push(moved);
    const options = leans(track, turn, ahead);
    METHODS.forEach(({ lean, part }, i) => {
      const off = moved - part * options[lean];
      if (!Number.isFinite(off)) return;
      errors[i].push(off);
      misses[i].miss.push(Math.abs(off));
      misses[i].still.push(Math.abs(moved));
    });
  }
  return {
    turn,
    misses: misses.map(({ miss, still }) => ({
      miss: miss.length > 0 ? mean(miss) : NaN,
      still: still.length > 0 ? mean(still) : NaN,
    })),
    errors,
  };
}

interface Choice {
  method: Method;
  low: number;
  high: number;
}

export interface View {
  now: number;
  expected: number;
  low: number;
  high: number;
  method: Method;
}

/** Expected moves read from the other figures, by the turn stood at, then by country or good. */
export type Beside = ReadonlyMap<number, ReadonlyMap<string, number>>;

const EVEN = 0.5;
const SHARES = [EVEN, 0, 1] as const;

/** One past start, as it would have been forecast then. */
interface Replay {
  turn: number;
  miss: number;
  /** The same miss for each share of the forecast taken from the other figures. */
  byShare: number[];
  still: number;
  inside: number;
  /** How many times wider the range needed to be, for each figure. */
  needed: number[];
}

/** Ranges aim to hold this share of real figures. */
export const AIM = 0.8;
const LEAST_WIDENED = 2;

export class Teacher {
  private lessons: Lesson[] = [];
  readonly replays: Replay[] = [];

  constructor(
    private tracks: readonly Track[],
    private ahead: number,
    /**
     * The same figure in worlds that are over. Their misses can only make ranges wider, unless
     * this world is too young to have taught anything yet.
     */
    private elsewhere: readonly Teacher[] = [],
    private beside: Beside = new Map()
  ) {
    const last = Math.max(0, ...tracks.map((track) => track.values.length - 1));
    for (let turn = FIRST_LESSON; turn + ahead <= last; turn += LEARN_EVERY) {
      const lesson = lessonAt(tracks, turn, ahead);
      if (lesson.errors[METHODS.length].length > 0) this.lessons.push(lesson);
    }
    for (let turn = FIRST_START; turn + ahead <= last; turn += START_EVERY) this.replay(turn);
  }

  private replay(turn: number) {
    const choice = this.choose(turn);
    if (!choice) return;
    const widen = this.widen(turn);
    const marks = this.tracks.flatMap((track) => {
      const view = this.view(track, turn, choice, 1);
      const actual = track.values[turn + this.ahead];
      if (!view || !Number.isFinite(actual)) return [];
      const own = this.move(track, turn, choice.method);
      const off = actual - view.expected;
      const reach = off < 0 ? view.expected - view.low : view.high - view.expected;
      return {
        miss: Math.abs(off),
        byShare: SHARES.map((share) =>
          Math.abs(actual - view.now - this.withOthers(track, turn, own, share))
        ),
        still: Math.abs(actual - view.now),
        needed: off === 0 ? 0 : reach > 0 ? Math.abs(off) / reach : Infinity,
      };
    });
    if (marks.length < 2) return;
    this.replays.push({
      turn,
      miss: mean(marks.map((mark) => mark.miss)),
      byShare: SHARES.map((_, i) => mean(marks.map((mark) => mark.byShare[i]))),
      still: mean(marks.map((mark) => mark.still)),
      inside: mean(marks.map((mark) => Number(mark.needed <= widen))),
      needed: marks.map((mark) => mark.needed),
    });
  }

  /** The best method judging only by forecasts that had already come due. */
  private choose(turn: number): Choice | null {
    const own = this.lessons.filter((lesson) => lesson.turn + this.ahead <= turn);
    const over =
      own.length >= LEAST_LESSONS ? own : this.elsewhere.flatMap((teacher) => teacher.lessons);
    if (over.length < LEAST_LESSONS) return null;
    let best = METHODS.length;
    let ratio = WORTH_IT;
    METHODS.forEach((_, i) => {
      const fit = over
        .map((lesson) => lesson.misses[i])
        .filter(({ miss }) => Number.isFinite(miss));
      if (fit.length < LEAST_LESSONS) return;
      const mine = mean(fit.map(({ miss }) => miss)) / mean(fit.map(({ still }) => still));
      if (mine < ratio) {
        ratio = mine;
        best = i;
      }
    });
    // A range always includes the figure it surrounds.
    let low = 0;
    let high = 0;
    for (const lessons of [over, ...this.elsewhere.map((teacher) => teacher.lessons)]) {
      const off = lessons.flatMap((lesson) => lesson.errors[best]);
      if (off.length === 0) continue;
      low = Math.min(low, quantile(off, (1 - AIM) / 2));
      high = Math.max(high, quantile(off, (1 + AIM) / 2));
    }
    return { method: METHODS[best] ?? STAY, low, high };
  }

  /** Past ranges that proved too narrow make the next ones wider, never narrower. */
  private widen(turn: number): number {
    const due = this.replays.filter((replay) => replay.turn + this.ahead <= turn);
    if (due.length < LEAST_WIDENED) return 1;
    const needed = quantile(
      due.flatMap((replay) => replay.needed),
      AIM
    );
    return Number.isFinite(needed) ? Math.max(1, needed) : 1;
  }

  /** What the figure's own past says it will move by. */
  private move(track: Track, turn: number, method: Method): number {
    const lean = method.lean < 0 ? 0 : leans(track, turn, this.ahead)[method.lean];
    return Number.isFinite(lean) ? method.part * lean : 0;
  }

  private withOthers(track: Track, turn: number, own: number, share: number): number {
    const other = this.beside.get(turn)?.get(track.who);
    return other === undefined ? own : own + share * (other - own);
  }

  /** Half each, until enough forecasts have come due to show that one side does better. */
  private shareOfOthers(turn: number): number {
    const due = this.replays.filter((replay) => replay.turn + this.ahead <= turn);
    if (due.length < LEAST_LESSONS) return EVEN;
    const misses = SHARES.map((_, i) => mean(due.map((replay) => replay.byShare[i])));
    return SHARES[misses.indexOf(Math.min(...misses))];
  }

  private view(track: Track, turn: number, choice: Choice, widen: number): View | null {
    const now = track.values[turn];
    if (!Number.isFinite(now)) return null;
    const { method, low, high } = choice;
    const own = this.move(track, turn, method);
    const expected = now + this.withOthers(track, turn, own, this.shareOfOthers(turn));
    return { now, expected, low: expected + low * widen, high: expected + high * widen, method };
  }

  /** The expected value and its range, on the track's own scale. */
  forecast(track: Track, turn: number): View | null {
    const choice = this.choose(turn);
    return choice && this.view(track, turn, choice, this.widen(turn));
  }
}

export interface OutlookScore {
  ahead: number;
  miss: number;
  still: number;
  ratio: number;
  won: number;
  starts: number;
  separate: number;
  /** Share of real figures that landed inside the range, which aims for 0.8. */
  inside: number;
  grade: "beats no change" | "early signs" | "no better than no change";
}

/** One stretch of history can flatter a method, so with a single one it must win by far more. */
const ONE_START_RATIO = 0.6;
/** A range that held less often than this in the past is not worth showing. */
export const LEAST_INSIDE = 0.65;

/** How past starts did, each with its method and range chosen from what was known then. */
export function gradeOutlook(teacher: Teacher, ahead: number): OutlookScore | null {
  const rows = teacher.replays;
  if (rows.length === 0) return null;
  const miss = mean(rows.map((row) => row.miss));
  const still = mean(rows.map((row) => row.still));
  const won = rows.filter((row) => row.miss < row.still).length / rows.length;
  const separate = separateStarts(
    rows.map((row) => row.turn),
    ahead
  );
  const ratio = still > 0 ? miss / still : 1;
  const better = ratio <= (separate > 1 ? MOST_RATIO : ONE_START_RATIO) && won > LEAST_WON;
  return {
    ahead,
    miss,
    still,
    ratio,
    won,
    starts: rows.length,
    separate,
    inside: mean(rows.map((row) => row.inside)),
    grade: !better
      ? "no better than no change"
      : separate >= ENOUGH_SEPARATE
        ? "beats no change"
        : "early signs",
  };
}
