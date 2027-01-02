/** What a change does, read from two forecasts of one market: with it and without it. */

export interface ForecastTurn {
  turn: number;
  metrics: Readonly<Record<string, number>>;
}

export interface ChangeEffect {
  metric: string;
  /** Percent for a level and points for a share, both as fractions, after each turn. */
  byTurn: number[];
}

/** Smaller than this is not worth a line, and too small to judge a direction by. */
export const WORTH_A_LINE = 0.005;
/** One wild price must not decide how good a forecast is. */
const MOST = 1;

const isLevel = (metric: string) => metric.startsWith("level.");

/** Only figures both forecasts have on every turn. */
export function effectsOf(
  without: readonly ForecastTurn[],
  withIt: readonly ForecastTurn[]
): ChangeEffect[] {
  const turns = Math.min(without.length, withIt.length);
  if (turns === 0) return [];
  return Object.keys(without[0].metrics).flatMap((metric) => {
    const byTurn = Array.from({ length: turns }, (_, at) => {
      const before = without[at].metrics[metric];
      const after = withIt[at].metrics[metric];
      return isLevel(metric) ? after / before - 1 : after - before;
    });
    return byTurn.every(Number.isFinite) ? [{ metric, byTurn }] : [];
  });
}

/** The middle of repeated runs, turn by turn, over figures every run has. */
export function averageRun(runs: readonly (readonly ForecastTurn[])[]): ForecastTurn[] {
  const turns = Math.min(...runs.map((run) => run.length));
  return Array.from({ length: turns }, (_, at) => ({
    turn: runs[0][at].turn,
    metrics: Object.fromEntries(
      Object.keys(runs[0][at].metrics).map((metric) => [
        metric,
        runs.reduce((sum, run) => sum + run[at].metrics[metric], 0) / runs.length,
      ])
    ),
  }));
}

export interface ChangeMark {
  /** Turns after the first one with the change. */
  ahead: number;
  /** Figures that really moved. */
  figures: number;
  /** Share of them called in the right direction. */
  rightWay: number;
  /** Average miss as a share of the miss from saying the change does nothing. */
  ratio: number;
}

const clip = (value: number) => Math.max(-MOST, Math.min(MOST, value));

/** Marks forecast effects against the same effects in turns that were fully played. */
export function markEffects(
  forecast: readonly ChangeEffect[],
  played: readonly ChangeEffect[]
): ChangeMark[] {
  const said = new Map(forecast.map((one) => [one.metric, one.byTurn]));
  const turns = Math.min(forecast[0]?.byTurn.length ?? 0, played[0]?.byTurn.length ?? 0);
  return Array.from({ length: turns }, (_, ahead) => {
    const pairs = played.flatMap(({ metric, byTurn }) => {
      const guess = said.get(metric)?.[ahead];
      const real = byTurn[ahead];
      return guess === undefined || Math.abs(real) < 2 * WORTH_A_LINE
        ? []
        : [{ guess: clip(guess), real: clip(real) }];
    });
    const sum = (read: (pair: { guess: number; real: number }) => number) =>
      pairs.reduce((total, pair) => total + read(pair), 0);
    return {
      ahead,
      figures: pairs.length,
      rightWay: pairs.filter((p) => p.guess * p.real > 0).length / pairs.length,
      ratio: sum((p) => Math.abs(p.guess - p.real)) / sum((p) => Math.abs(p.real)),
    };
  }).filter((mark) => mark.figures > 0);
}

const HEADLINES: readonly [string, string][] = [
  ["level.revenue", "Company sales"],
  ["share.margin", "Profit margin"],
  ["level.wages", "Wages paid"],
  ["level.price", "Prices on average"],
  ["level.householdBasket", "What shoppers buy"],
  ["share.householdFill", "Shoppers' orders filled"],
  ["share.capacityUsed", "Plant capacity used"],
  ["share.losing", "Plants losing money"],
];

const GROUPS: readonly [string, string][] = [
  ["level.price:", "Prices that move most"],
  ["share.fill:", "Goods easier or harder to get"],
  ["level.revenue:", "Industry sales"],
  ["share.margin:", "Industry profit margins"],
];
const SHOWN = 8;

export const amount = (metric: string, value: number) =>
  `${value >= 0 ? "+" : ""}${(100 * value).toFixed(1)}${isLevel(metric) ? "%" : " points"}`;

/** First turn, the middle and the last, without repeats. */
export const momentsOf = (turns: number) => [
  ...new Set([0, Math.floor((turns - 1) / 2), turns - 1].filter((at) => at >= 0)),
];

const table = (rows: readonly ChangeEffect[], name: (metric: string) => string) => {
  const moments = momentsOf(rows[0].byTurn.length);
  return [
    `| | ${moments.map((at) => `${at + 1} ${at === 0 ? "turn" : "turns"}`).join(" | ")} |`,
    `|${" --- |".repeat(moments.length + 1)}`,
    ...rows.map(
      ({ metric, byTurn }) =>
        `| ${name(metric)} | ${moments.map((at) => amount(metric, byTurn[at])).join(" | ")} |`
    ),
  ];
};

export function effectLines(effects: readonly ChangeEffect[]): string[] {
  const size = ({ byTurn }: ChangeEffect) => Math.abs(byTurn[byTurn.length - 1]);
  const headlines = HEADLINES.flatMap(([metric]) => effects.find((e) => e.metric === metric) ?? []);
  const names = new Map(HEADLINES);
  const lines =
    headlines.length > 0 ? table(headlines, (metric) => names.get(metric) ?? metric) : [];
  for (const [prefix, title] of GROUPS) {
    const rows = effects
      .filter((one) => one.metric.startsWith(prefix) && size(one) >= WORTH_A_LINE)
      .sort((a, b) => size(b) - size(a))
      .slice(0, SHOWN);
    if (rows.length > 0)
      lines.push("", `## ${title}`, "", ...table(rows, (metric) => metric.slice(prefix.length)));
  }
  return lines;
}
