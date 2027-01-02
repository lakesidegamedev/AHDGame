/** The economy days and weeks ahead, learned from its own history. */
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { deserialize, serialize } from "node:v8";
import { z } from "zod";
import { quantile } from "@/lib/econometrics/rules/statistics";
import { callsOf, markCalled, type Called, type CalledScore } from "./rules/calledRules";
import {
  AHEAD,
  AIM,
  LEAST_INSIDE,
  gradeOutlook,
  standingAt,
  Teacher,
  trackOf,
  type Beside,
  type OutlookScore,
  type Scale,
  type Track,
  type View,
} from "./rules/outlookRules";
import {
  sameOpening,
  scoreSimulated,
  SIMULATED_AHEAD,
  type SimulatedScore,
} from "./rules/simulatedRules";
import { pastWorlds, runJoint, runRows, simulatedWorlds } from "./statistics";
import { folder } from "./store";

interface Family {
  scale: Scale;
  /** Columns who, turn and value. */
  sql: string;
  /** Where a simulation keeps it, if elsewhere. */
  simulated?: string;
  /** The figures it is read beside. Countries by default. */
  beside?: Group;
}
type Group = "rates" | "countries" | "goods";
type Sign = Pick<Family, "scale" | "sql">;

const money = (value: string): Family => ({
  scale: "amount",
  sql: `SELECT country AS who, turn, sum(${value}) AS value FROM money GROUP BY 1, 2`,
});
const firms = (value: string): Family => ({
  scale: "amount",
  sql: `SELECT country AS who, turn, sum(${value}) AS value FROM firms GROUP BY 1, 2`,
});
const macro = (metric: string): Family => ({
  scale: "amount",
  sql: `SELECT country AS who, turn, sum(value) AS value FROM macro WHERE metric = '${metric}' GROUP BY 1, 2`,
});
const rate = (column: string): Family => ({
  scale: "rate",
  sql: `SELECT country AS who, turn, max(${column}) AS value FROM countryTurnTelemetry GROUP BY 1, 2`,
});
const perCountry = (value: string): Sign => ({
  scale: "rate",
  sql: `SELECT country AS who, turn, ${value} AS value FROM firms GROUP BY 1, 2`,
});
const perGood = (value: string, scale: Scale): Sign => ({
  scale,
  sql: `SELECT good AS who, turn, ${value} AS value FROM goods GROUP BY 1, 2`,
});
const shopping = (asked: string, filled: string): Sign => ({
  scale: "rate",
  sql: `SELECT country AS who, turn, sum(${filled} * price) / nullif(sum(${asked} * price), 0) AS value FROM goods GROUP BY 1, 2`,
});

const FAMILIES: Record<string, Family> = {
  gdp: macro("economic.gdp"),
  population: macro("population.population"),
  householdCash: money("coalesce(estimatedHouseholdLiquid, householdLiquid)"),
  governmentDebt: money("sovereignBondsOutstanding"),
  credit: money("creditOutstanding"),
  bankDeposits: money("bankDeposits"),
  companyCash: money("corporateLiquid"),
  companyRevenue: firms("revenue"),
  companyValue: firms("marketCap"),
  jobs: firms("headcount"),
  prices: {
    beside: "goods",
    scale: "amount",
    sql: "SELECT good AS who, turn, max(price) AS value FROM goods WHERE price > 0 GROUP BY 1, 2",
    simulated: "SELECT commodity AS who, turn, globalPrice AS value FROM commodityPriceHistory",
  },
  tradeVolume: {
    beside: "goods",
    scale: "amount",
    sql: "SELECT good AS who, turn, sum(filled) AS value FROM goods GROUP BY 1, 2",
  },
  ordersFilled: {
    beside: "goods",
    scale: "rate",
    sql: "SELECT good AS who, turn, 100 * sum(filled) / sum(requested) AS value FROM goods GROUP BY 1, 2 HAVING sum(requested) > 0",
  },
  inflation: { ...rate("macro_inflationRate"), beside: "rates" },
  unemployment: { ...rate("macro_unemploymentRate"), beside: "rates" },
  interestRate: { ...rate("macro_effectiveRate"), beside: "rates" },
  // Worked out here because the recorded ratio drops to nothing for weeks at a time.
  debtToGdp: {
    scale: "amount",
    sql: `SELECT who, turn, debt / gdp AS value
      FROM (SELECT country AS who, turn, sum(sovereignBondsOutstanding) AS debt FROM money GROUP BY 1, 2)
      JOIN (SELECT country AS who, turn, sum(value) AS gdp FROM macro WHERE metric = 'economic.gdp' GROUP BY 1, 2)
      USING (who, turn)`,
  },
  taxRevenue: { ...rate("fiscal_revenueTotal"), scale: "amount" },
  spending: { ...rate("fiscal_spendingTotal"), scale: "amount" },
};

const RATES: Sign[] = [
  FAMILIES.inflation,
  FAMILIES.unemployment,
  FAMILIES.interestRate,
  rate("macro_primeRate"),
  rate("macro_targetInflation"),
  rate("macro_wageGrowth"),
  rate("macro_gdpGrowth"),
  rate("macro_outputGap"),
];
/** What each kind of figure may be read from. A figure is never read from itself. */
const BESIDE: Record<Group, Sign[]> = {
  rates: RATES,
  countries: [
    FAMILIES.gdp,
    FAMILIES.population,
    FAMILIES.householdCash,
    FAMILIES.governmentDebt,
    FAMILIES.credit,
    FAMILIES.bankDeposits,
    FAMILIES.companyCash,
    FAMILIES.companyRevenue,
    FAMILIES.companyValue,
    FAMILIES.jobs,
    FAMILIES.debtToGdp,
    FAMILIES.taxRevenue,
    FAMILIES.spending,
    ...RATES,
    firms("totalCosts"),
    firms("cost_wages"),
    firms("cost_inputs"),
    { ...perCountry("count(DISTINCT firm)"), scale: "amount" },
    perCountry("greatest(-1, least(1, sum(income) / nullif(sum(revenue), 0)))"),
    perCountry(
      "greatest(-0.5, least(0.5, sum(income) / nullif(sum(greatest(liquidCapital, 0)), 0)))"
    ),
    perCountry("sum(CASE WHEN income < 0 THEN revenue ELSE 0 END) / nullif(sum(revenue), 0)"),
    perCountry("ln(1 + greatest(0, sum(liquidCapital)) / nullif(sum(totalCosts), 0))"),
    shopping("requested", "filled"),
    shopping("household_requested", "household_filled"),
  ],
  goods: [
    FAMILIES.prices,
    FAMILIES.tradeVolume,
    FAMILIES.ordersFilled,
    perGood("sum(requested)", "amount"),
    perGood("sum(supply)", "amount"),
    perGood("sum(company_requested)", "amount"),
    perGood("ln(max(price) / nullif(min(nullif(price, 0)), 0))", "rate"),
  ],
};

const ENOUGH_TURNS = 300;

interface Read {
  last: number;
  tracks: Track[];
}

/** An older or simulated world may never have recorded a figure. Anything else is a fault. */
const orNone = (error: Error): Read => {
  if (error.message.includes("does not exist")) return { last: 0, tracks: [] };
  throw error;
};

async function readTracks(name: string, data?: string): Promise<Read> {
  const { last, tracks } = await readAll(FAMILIES[name].sql, FAMILIES[name].scale, data);
  return {
    last,
    tracks: tracks.filter(
      ({ values }) =>
        values.filter(Number.isFinite).length >= ENOUGH_TURNS && Number.isFinite(values[last])
    ),
  };
}

async function readAll(sql: string, scale: Scale, data?: string): Promise<Read> {
  const { rows } = await runRows(sql, data);
  const byWho = new Map<string, { turn: number; value: number }[]>();
  let last = 0;
  for (const [who, turn, value] of rows) {
    if (who === null || value === null) continue;
    const list = byWho.get(String(who)) ?? [];
    byWho.set(String(who), list);
    list.push({ turn: Number(turn), value: Number(value) });
    last = Math.max(last, Number(turn));
  }
  return { last, tracks: [...byWho].map(([who, list]) => trackOf(who, list, last, scale)) };
}

export interface Ahead {
  ahead: number;
  score: OutlookScore;
  /** Miss against no change for the same method in each world that is over. */
  earlier: number[];
  /** One for each country or good, in the order of the tracks. */
  views: (View | null)[];
}

export interface Outlook {
  name: string;
  scale: Scale;
  last: number;
  tracks: Track[];
  distances: Ahead[];
}

/** What the other figures say, for every turn a teacher stands at. */
async function besideOf(name: string, last: number): Promise<(ahead: number) => Beside> {
  const { scale, sql, beside = "countries" } = FAMILIES[name];
  const { moves } = await runJoint({
    target: { scale, sql },
    beside: BESIDE[beside]
      .filter((one) => one.sql !== sql)
      .map((one) => ({ scale: one.scale, sql: one.sql })),
    ahead: AHEAD,
    turns: standingAt(last),
  });
  return (ahead) =>
    new Map(
      Object.entries(moves[ahead] ?? {}).map(([turn, by]) => [
        Number(turn),
        new Map(Object.entries(by)),
      ])
    );
}

async function workOut(name: string): Promise<Outlook> {
  const [{ last, tracks }, ...before] = await Promise.all([
    readTracks(name),
    ...pastWorlds().map((data) => readTracks(name, data).catch(orNone)),
  ]);
  const beside = await besideOf(name, last);
  const distances = AHEAD.flatMap((ahead) => {
    const elsewhere = before.map((world) => new Teacher(world.tracks, ahead));
    const teacher = new Teacher(tracks, ahead, elsewhere, beside(ahead));
    const score = gradeOutlook(teacher, ahead);
    if (!score) return [];
    const earlier = elsewhere.flatMap((one) => gradeOutlook(one, ahead)?.ratio ?? []);
    return [{ ahead, score, earlier, views: tracks.map((one) => teacher.forecast(one, last)) }];
  });
  return { name, scale: FAMILIES[name].scale, last, tracks, distances };
}

const WORKINGS = ["outlook.ts", "statistics.ts", "stats/joint.py", "rules/outlookRules.ts"];

/** Changes whenever new turns are loaded, a world is added, or the way of forecasting changes. */
function edition(): string {
  const seen = createHash("sha256");
  for (const file of WORKINGS) seen.update(readFileSync(path.join(__dirname, file)));
  for (const data of [folder("data"), ...pastWorlds()])
    for (const table of ["macro", "money", "firms", "goods", "countryTurnTelemetry"]) {
      const home = path.join(data, table);
      if (!existsSync(home)) continue;
      for (const file of readdirSync(home).sort())
        seen.update(`${home}/${file} ${statSync(path.join(home, file)).mtimeMs}\n`);
    }
  return seen.digest("hex").slice(0, 24);
}

/** Each figure takes some seconds to work out, so it is kept until new turns are loaded. */
async function outlookOf(name: string, now: string): Promise<Outlook> {
  const file = path.join(folder("outlooks"), name);
  if (existsSync(file)) {
    const kept = deserialize(readFileSync(file)) as { edition: string; outlook: Outlook };
    if (kept.edition === now) return kept.outlook;
  }
  const outlook = await workOut(name);
  const partial = `${file}.${randomUUID()}`;
  writeFileSync(partial, serialize({ edition: now, outlook }));
  renameSync(partial, file);
  keepCalls(outlook);
  return outlook;
}

/** The first forecast from a turn is the one that counts, so it is never written over. */
function keepCalls({ name, scale, last, tracks, distances }: Outlook): void {
  const calls = callsOf(
    tracks,
    distances.map((one) => ({ ...one, earned: earned(one) }))
  );
  const file = path.join(folder("called"), `${String(last).padStart(6, "0")}-${name}.json`);
  if (calls.length === 0 || existsSync(file)) return;
  const called: Called = {
    figure: name,
    scale,
    turn: last,
    madeAt: new Date().toISOString(),
    calls,
  };
  const partial = `${file}.${randomUUID()}.partial`;
  writeFileSync(partial, JSON.stringify(called));
  renameSync(partial, file);
}

/** How the forecasts kept from earlier turns came out. */
export function markCalls(outlooks: readonly Outlook[]): Map<string, CalledScore[]> {
  const home = folder("called");
  const kept = readdirSync(home)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(path.join(home, file), "utf8")) as Called);
  return new Map(
    outlooks.map(({ name, tracks }) => [
      name,
      markCalled(
        kept.filter((one) => one.figure === name),
        tracks
      ),
    ])
  );
}

/** Each one starts its own query, so they go a few at a time. */
const AT_ONCE = 3;

export async function readOutlooks(names: readonly string[]): Promise<Outlook[]> {
  const waiting = names.map((name, index) => ({ name, index }));
  const found: Outlook[] = [];
  const now = edition();
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift())
        found[next.index] = await outlookOf(next.name, now);
    })
  );
  return found;
}

export interface SimulatedWorld {
  name: string;
  /** Turns it played, or null when it did not open like this world. */
  turns: number | null;
  figures: { figure: string; scores: SimulatedScore[] }[];
}

/** How near each finished simulation came to what this world then did. */
export async function simulatedMarks(): Promise<SimulatedWorld[]> {
  const marks: SimulatedWorld[] = [];
  for (const data of simulatedWorlds()) {
    const name = path.basename(path.dirname(data));
    const pair = async (figure: string) => {
      const { sql, simulated, scale } = FAMILIES[figure];
      const run = await readAll(simulated ?? sql, scale, data).catch(orNone);
      const early = `SELECT * FROM (${sql}) WHERE turn <= ${run.last}`;
      return { figure, run, real: await readAll(early, scale) };
    };
    const opening = await pair("gdp");
    if (!sameOpening(opening.real.tracks, opening.run.tracks)) {
      marks.push({ name, turns: null, figures: [] });
      continue;
    }
    const figures: SimulatedWorld["figures"] = [];
    for (const figure of FIGURES) {
      const { run, real } = figure === "gdp" ? opening : await pair(figure);
      const scores = SIMULATED_AHEAD.flatMap(
        (ahead) => scoreSimulated(real.tracks, run.tracks, ahead) ?? []
      );
      if (scores.length > 0) figures.push({ figure, scores });
    }
    marks.push({ name, turns: opening.run.last, figures });
  }
  return marks;
}

export const FIGURES = Object.keys(FAMILIES) as [string, ...string[]];

export const outlookSchema = z
  .object({
    /** Figures to show for each country or good. Leave out for a summary of all of them. */
    figures: z.array(z.enum(FIGURES)).min(1).max(6).optional(),
    /** Only these, such as "US" or "steel". */
    who: z.array(z.string().max(40)).max(30).optional(),
  })
  .strict();

const DISTANCE: Record<number, string> = {
  24: "1 day",
  72: "3 days",
  168: "1 week",
  336: "2 weeks",
};
const heads = AHEAD.map((ahead) => DISTANCE[ahead]).join(" | ");
const rule = (columns: number) => `|${" --- |".repeat(columns)}`;

const signed = (value: number) => {
  const text = Math.abs(value) >= 10 ? value.toFixed(0) : value.toFixed(1);
  return `${Number(text) > 0 ? "+" : ""}${Number(text) === 0 ? "0" : text}`;
};
/** A move on the track's own scale, as percent for amounts and points for rates. */
const move = (scale: Scale, by: number) => {
  if (scale === "rate") return signed(by);
  const times = Math.exp(by);
  return times >= 3 ? `x${times.toFixed(times < 10 ? 1 : 0)}` : `${signed(100 * (times - 1))}%`;
};
const level = (scale: Scale, value: number) => {
  const plain = scale === "amount" ? Math.exp(value) : value;
  return new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 }).format(
    plain
  );
};

const failed = (ratio: number) => ratio >= 1;
const earned = ({ score }: Ahead) => score.grade !== "no better than no change";
const size = (scale: Scale, miss: number) => move(scale, miss).replace("+", "");

function summary(all: readonly Outlook[]): string[] {
  const good = all.filter((one) => one.distances.some(earned));
  const cell = ({ scale, distances }: Outlook, ahead: number) => {
    const found = distances.find((one) => one.ahead === ahead);
    if (!found || !earned(found)) return "no";
    const moves = found.views.flatMap((view) => (view ? [view.expected - view.now] : []));
    const { score } = found;
    return `${move(scale, quantile(moves, 0.5))} (off by ${size(scale, score.miss)}, no change ${size(scale, score.still)})${score.grade === "early signs" ? " *" : ""}${found.earlier.some(failed) ? " (failed in an earlier world)" : ""}`;
  };
  return [
    "Expected move of the middle country or good. In brackets, how far past forecasts were off, next to guessing no change.",
    "",
    `| Figure | ${heads} |`,
    rule(AHEAD.length + 1),
    ...good.map((one) => `| ${one.name} | ${AHEAD.map((ahead) => cell(one, ahead)).join(" | ")} |`),
    "",
    `Nothing beats guessing no change for ${all
      .filter((one) => !good.includes(one))
      .map((one) => one.name)
      .join(", ")}, or where it says no.`,
  ];
}

function detail({ name, scale, tracks, distances }: Outlook, who?: readonly string[]): string[] {
  const wanted = who?.map((one) => one.toLowerCase());
  const shown = tracks.flatMap((track, index) =>
    !wanted || wanted.includes(track.who.toLowerCase()) ? [{ track, index }] : []
  );
  if (shown.length === 0)
    return [`## ${name}`, "", `Known here: ${tracks.map((track) => track.who).join(", ")}`, ""];
  const cell = (index: number, ahead: number) => {
    const found = distances.find((one) => one.ahead === ahead);
    const view = found?.views[index];
    if (!found || !view) return "unknown";
    const expected = earned(found) ? move(scale, view.expected - view.now) : "?";
    if (found.score.inside < LEAST_INSIDE) return `${expected}, no safe range`;
    return `${expected} (${move(scale, view.low - view.now)} to ${move(scale, view.high - view.now)})`;
  };
  return [
    `## ${name}`,
    "",
    `| | Now | ${heads} |`,
    rule(AHEAD.length + 2),
    ...shown.map(
      ({ track, index }) =>
        `| ${track.who} | ${level(scale, track.values[track.values.length - 1])} | ${AHEAD.map((ahead) => cell(index, ahead)).join(" | ")} |`
    ),
    `| Record | | ${AHEAD.map((ahead) => {
      const { score, earlier = [] } = distances.find((one) => one.ahead === ahead) ?? {};
      const before = earlier.map((ratio) => `, ${ratio.toFixed(2)} in an earlier world`).join("");
      return score
        ? `${score.grade}, ${score.ratio.toFixed(2)} of its miss, range held ${Math.round(100 * score.inside)}%, ${score.separate} separate ${score.separate === 1 ? "start" : "starts"}${before}`
        : "too little history";
    }).join(" | ")} |`,
    "",
  ];
}

export async function outlookReport(input: unknown): Promise<string> {
  const { figures, who } = outlookSchema.parse(input);
  const all = await readOutlooks(figures ?? FIGURES);
  return [
    `# The economy ahead, from turn ${Math.max(...all.map((one) => one.last))}`,
    "",
    ...(figures ? all.flatMap((one) => detail(one, who)) : summary(all)),
    "",
    `Moves are percent for amounts and points for rates. Ranges aim to hold ${100 * AIM}% of real figures.${figures ? " A question mark means no method beat guessing no change, so only the usual range is shown. No safe range means past ranges failed too often." : " * means early signs: fewer than five separate past starts. x3 means three times as much."} It knows nothing of wars, laws or other choices players have not made yet.`,
  ].join("\n");
}

if (process.argv[1]?.endsWith("outlook.ts"))
  outlookReport(JSON.parse(process.argv[2] || "{}")).then(
    (answer) => {
      console.log(answer);
      process.exit(0);
    },
    (error) => {
      console.error(error);
      process.exit(1);
    }
  );
