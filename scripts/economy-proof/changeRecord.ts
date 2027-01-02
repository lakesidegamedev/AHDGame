/** Forecasts of changes, the same changes played in full, and how the two compare. */
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import { markEffects, type ChangeEffect, type ChangeMark } from "./rules/changeRules";
import type { HomeTurn } from "./rules/homeRules";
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
  /** What families in each country asked for and got on every turn, without the change and with it. */
  homes?: Record<"without" | "withIt", HomeTurn["homes"][]>;
}

const caseKey = ({ world, from, current, proposed, config }: ChangeCase) =>
  JSON.stringify([world, from, current, proposed, config]);
const read = (kind: "forecasts" | "answers"): KeptEffects[] =>
  readdirSync(folder("changes", kind)).map((name) =>
    readJson<KeptEffects>(path.join(folder("changes", kind), name))!
  );
function keep(
  kind: "forecasts" | "answers",
  one: ChangeCase,
  effects: ChangeEffect[],
  real?: number,
  homes?: KeptEffects["homes"]
) {
  const id = `change-${randomUUID().slice(0, 8)}`;
  const madeAt = new Date().toISOString();
  writeJson(path.join(folder("changes", kind), `${id}.json`), {
    id,
    madeAt,
    ...one,
    effects,
    real,
    homes,
  });
}

export const keepForecast = (
  one: ChangeCase,
  effects: ChangeEffect[],
  real: number,
  homes: NonNullable<KeptEffects["homes"]>
) => keep("forecasts", one, effects, real, homes);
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
export function markedChanges(): MarkedChange[] {
  const newest = (kind: "forecasts" | "answers") =>
    new Map(
      read(kind)
        .sort((a, b) => a.madeAt.localeCompare(b.madeAt))
        .map((one) => [caseKey(one), one])
    );
  const forecasts = newest("forecasts");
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
