/**
 * Live history, long-view projections, and the record of how good they were.
 *
 *   npm run economy:learn     marks old projections against real turns and makes new ones
 */
import path from "node:path";
import { MongoClient } from "mongodb";
import { withDerived } from "./rules/derivedRules";
import { longView, type LongView, type Point } from "./rules/longViewRules";
import { summarizeTurn, type OutcomeDoc } from "./rules/readingRules";
import { replayLongView, type ScoredForecast } from "./rules/scoreboardRules";
import {
  markPredictions,
  trackRecord,
  type MarkedPrediction,
  type Prediction,
  type TrackRecord,
} from "./rules/trackRecordRules";
import { HOME, readJson, writeJson } from "./store";

export const HORIZONS = [1, 6, 24, 72] as const;
/** A longer record gives more separate starting turns to score a far forecast from. */
const KEEP_TURNS = 1500;
const PER_FETCH = 60;

export interface Lesson {
  text: string;
  /** Figures it concerns. Empty means every check should hear it. */
  metrics: string[];
  evidence: string;
  at: string;
}

interface Memory {
  history: Record<string, Point[]>;
  open: Prediction[];
  marked: MarkedPrediction[];
  lessons: Lesson[];
}

const FILE = path.join(HOME, "memory.json");
const REPLAYS = path.join(HOME, "replays.json");

/** The long view's forecasts from past turns, scored. Made again each day. */
export interface Replays {
  turn: number;
  rows: ScoredForecast[];
}

export const readReplays = (): Replays => readJson<Replays>(REPLAYS) ?? { turn: 0, rows: [] };

const emptyMemory: Memory = { history: {}, open: [], marked: [], lessons: [] };
export const readMemory = (): Memory => ({ ...emptyMemory, ...readJson<Memory>(FILE) });

export function lessonsFor(metrics: readonly string[]): string[] {
  const heads = metrics.map((metric) => metric.split(":")[0]);
  return readMemory()
    .lessons.filter(
      (lesson) =>
        lesson.metrics.length === 0 ||
        lesson.metrics.some((metric) => heads.includes(metric.split(":")[0]))
    )
    .slice(-12)
    .map((lesson) => `${lesson.text} (${lesson.evidence})`);
}

export function addLesson(lesson: Omit<Lesson, "at">): Lesson {
  const memory = readMemory();
  const added = { ...lesson, at: new Date().toISOString() };
  // Saying the same thing again replaces the older version instead of piling up.
  const lessons = memory.lessons.filter((row) => row.text !== lesson.text);
  writeJson(FILE, { ...memory, lessons: [...lessons, added].slice(-200) });
  return added;
}

async function newTurns(have: ReadonlySet<number>): Promise<OutcomeDoc[]> {
  const uri = process.env.ECONOMY_PROOF_SOURCE_URI;
  if (!uri)
    throw new Error("Set ECONOMY_PROOF_SOURCE_URI to a read-only connection to read history");
  const client = await MongoClient.connect(uri, {
    readPreference: "secondaryPreferred",
    compressors: ["zlib"],
  });
  try {
    const outcomes = client
      .db(process.env.ECONOMY_PROOF_SOURCE_DB || "a-house-divided")
      .collection<OutcomeDoc>("producerMarketOutcomes");
    const latest = await outcomes.findOne({}, { sort: { turn: -1 }, projection: { turn: 1 } });
    if (!latest) return [];
    const oldest = await outcomes.findOne({}, { sort: { turn: 1 }, projection: { turn: 1 } });
    const first = Math.max(oldest?.turn ?? 1, latest.turn - KEEP_TURNS + 1);
    const ranges: number[] = [];
    for (let turn = first; turn <= latest.turn; turn += PER_FETCH) {
      const last = Math.min(latest.turn, turn + PER_FETCH - 1);
      // A turn the game never wrote would be asked for again daily, so old blocks need most.
      let known = 0;
      for (let t = turn; t <= last; t++) if (have.has(t)) known++;
      if (known < (last < latest.turn ? 0.9 * PER_FETCH : last - turn + 1)) ranges.push(turn);
    }
    const rows: OutcomeDoc[] = [];
    // Two ranges at a time keeps the load on the source small.
    while (ranges.length > 0)
      for (const part of await Promise.all(
        ranges.splice(0, 2).map((turn) =>
          outcomes
            .find({ turn: { $gte: turn, $lt: turn + PER_FETCH } })
            .project<OutcomeDoc>({
              turn: 1,
              clearingPrices: 1,
              "books.countryId": 1,
              "books.commodity": 1,
              "books.requested": 1,
              "books.filled": 1,
              "books.requestedBy.households": 1,
              "books.filledBy.households": 1,
            })
            .toArray()
        )
      ))
        rows.push(...part.filter((row) => !have.has(row.turn)));
    return rows;
  } finally {
    await client.close();
  }
}

const wanted = (metric: string) =>
  ["level.price", "level.householdBasket"].includes(metric.split(":")[0]) ||
  ["share.householdFill", "share.averageFill", "share.goodsShort", "share.fill"].includes(
    metric.split(":")[0]
  );

export async function learn(): Promise<{ turn: number; marked: number; made: number }> {
  const memory = readMemory();
  const have = new Set(Object.values(memory.history).flatMap((rows) => rows.map((r) => r.turn)));
  for (const outcome of await newTurns(have)) {
    const { metrics } = withDerived(summarizeTurn(outcome.turn, outcome, [], []));
    for (const [metric, value] of Object.entries(metrics))
      if (wanted(metric) && Number.isFinite(value))
        (memory.history[metric] ??= []).push({ turn: outcome.turn, value });
  }
  for (const metric of Object.keys(memory.history))
    memory.history[metric] = memory.history[metric]
      .sort((a, b) => a.turn - b.turn)
      .slice(-KEEP_TURNS);
  const turn = Math.max(
    0,
    ...Object.values(memory.history).flatMap((rows) => rows.at(-1)?.turn ?? 0)
  );
  const actual = new Map(
    Object.entries(memory.history).flatMap(([metric, rows]) =>
      rows.map((row) => [`${metric}@${row.turn}`, row.value] as const)
    )
  );
  const { marked, open } = markPredictions(memory.open, actual);
  memory.marked = [...memory.marked, ...marked].slice(-60_000);
  const fresh: Prediction[] = [];
  if (!open.some((row) => row.from === turn))
    for (const metric of Object.keys(memory.history)) {
      const view = projectMetric(metric, memory);
      for (const row of view?.projections ?? [])
        fresh.push({
          metric,
          from: turn,
          turn: turn + row.turnsAhead,
          expected: row.expected,
          low: row.low,
          high: row.high,
          still: view!.from.value,
        });
    }
  memory.open = [...open, ...fresh];
  // Lessons may have been added while history was loading.
  writeJson(FILE, { ...memory, lessons: readMemory().lessons });
  writeJson(REPLAYS, {
    turn,
    rows: Object.entries(memory.history).flatMap(([metric, rows]) =>
      replayLongView(metric, rows, HORIZONS)
    ),
  } satisfies Replays);
  return { turn, marked: marked.length, made: fresh.length };
}

export function projectMetric(metric: string, memory: Memory = readMemory()): LongView | null {
  return longView(
    metric,
    memory.history[metric] ?? [],
    HORIZONS,
    trackRecord(metric, memory.marked).widen
  );
}

export function records(metrics?: readonly string[]): TrackRecord[] {
  const memory = readMemory();
  return (metrics ?? Object.keys(memory.history)).map((metric) =>
    trackRecord(metric, memory.marked)
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename)
  learn().then(
    (done) => {
      console.log(JSON.stringify(done));
      process.exit(0);
    },
    (error) => {
      console.error(error);
      process.exit(1);
    }
  );
