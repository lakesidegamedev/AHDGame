/** Forecasts of changes, the same changes played in full, and how the two compare. */
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import type { PathStep } from "./marketPath";
import { markEffects, type ChangeEffect, type ChangeMark } from "./rules/changeRules";
import { pastCalls, type PastCall } from "./rules/trustRules";
import { folder, readJson, writeJson } from "./store";

/** What was compared, so a forecast and a played answer can find each other. */
export interface ChangeCase {
  world: string;
  /** The world copy the version without the change started from. */
  from: string;
  current: string;
  proposed: string;
  config: Record<string, unknown>;
}
interface KeptEffects extends ChangeCase {
  id: string;
  madeAt: string;
  effects: ChangeEffect[];
  /** Turns at the start that the game played in full, so they were not forecast. */
  real?: number;
  /** Both whole paths, so either can be marked once the real game has played those turns. */
  paths?: Record<"without" | "withIt", PathStep[]>;
}

const caseKey = ({ world, from, current, proposed, config }: ChangeCase) =>
  JSON.stringify([world, from, current, proposed, config]);
/** The quick model is marked apart from the full rules, since it earns its own trust. */
export type ForecastKind = "forecasts" | "quick";
const read = (kind: ForecastKind | "answers"): KeptEffects[] =>
  readdirSync(folder("changes", kind)).map((name) =>
    readJson<KeptEffects>(path.join(folder("changes", kind), name))!
  );
function keep(
  kind: ForecastKind | "answers",
  one: ChangeCase,
  effects: ChangeEffect[],
  real?: number,
  paths?: KeptEffects["paths"]
) {
  const id = `change-${randomUUID().slice(0, 8)}`;
  const madeAt = new Date().toISOString();
  writeJson(path.join(folder("changes", kind), `${id}.json`), {
    id,
    madeAt,
    ...one,
    effects,
    real,
    paths,
  });
}

export const keepForecast = (
  one: ChangeCase,
  effects: ChangeEffect[],
  real: number,
  paths?: KeptEffects["paths"],
  kind: ForecastKind = "forecasts"
) => keep(kind, one, effects, real, paths);
/** Kept by a proof, which plays every turn in full. */
export const keepAnswer = (one: ChangeCase, effects: ChangeEffect[]) =>
  keep("answers", one, effects);

export interface MarkedChange extends ChangeCase {
  /** The change had been played before it was forecast, so this tests the method, not foresight. */
  replay: boolean;
  calls: PastCall[];
  marks: ChangeMark[];
}

/** Each change that was both forecast and played in full. The newest of each counts. */
export function markedChanges(made: ForecastKind = "forecasts"): MarkedChange[] {
  const newest = (kind: ForecastKind | "answers") =>
    new Map(
      read(kind)
        .sort((a, b) => a.madeAt.localeCompare(b.madeAt))
        .map((one) => [caseKey(one), one])
    );
  const forecasts = newest(made);
  return [...newest("answers")].flatMap(([key, answer]) => {
    const forecast = forecasts.get(key);
    if (!forecast) return [];
    const { world, from, current, proposed, config } = answer;
    const marks = markEffects(forecast.effects, answer.effects).filter(
      (mark) => mark.ahead >= (forecast.real ?? 1)
    );
    const replay = forecast.madeAt > answer.madeAt;
    const calls = pastCalls(forecast.effects, answer.effects, forecast.real ?? 1);
    return marks.length > 0
      ? [{ world, from, current, proposed, config, replay, marks, calls }]
      : [];
  });
}

const percent = (value: number) => `${Math.round(100 * value)}%`;

export function recordLines(turns: number, marked: readonly MarkedChange[]): string[] {
  const lines = marked.map(({ world, proposed, replay, marks }) => {
    const mark = marks.filter((one) => one.ahead <= turns).at(-1) ?? marks[0];
    return `- ${proposed.slice(0, 10)} on ${world}, after ${mark.ahead + 1} turns: right direction on ${percent(mark.rightWay)} of ${mark.figures} figures that moved, average miss ${percent(mark.ratio)} of the size of the moves${replay ? " (forecast after it was played, as a test)" : ""}`;
  });
  return [
    "## How earlier forecasts of changes turned out",
    "",
    "Only turns that were forecast count. A coin gets half of the directions right.",
    "",
    ...(lines.length > 0 ? lines : ["None has been played in full yet."]),
  ];
}
