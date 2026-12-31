/**
 * Shocks one game rule and rolls it along real history, in seconds and with no world.
 *
 *   npm run game:rule -- test.json
 *
 * Works on any exported function that takes one object, in any part of the game.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  casesOf,
  compareReactions,
  middleTrack,
  reactionOf,
  ruleTestSchema,
  type RuleTest,
  type Track,
} from "./rules/ruleTestRules";
import type { RuleJob } from "./ruleWorker";
import { runRows } from "./statistics";
import { checkoutCode, engineCommand, folder, REPOSITORY, resolveCommit } from "./store";

const run = promisify(execFile);
type Inputs = Record<string, unknown>;

async function answers(commit: string, job: Omit<RuleJob, "out">): Promise<number[][]> {
  const source = checkoutCode(commit);
  const file = path.join(folder("rules"), `${randomUUID()}.json`);
  const out = `${file}.out`;
  writeFileSync(file, JSON.stringify({ ...job, out }));
  try {
    await run(
      ...engineCommand(
        path.join(REPOSITORY, "node_modules/tsx/dist/cli.mjs"),
        "--tsconfig",
        path.join(source, "tsconfig.json"),
        path.join(__dirname, "ruleWorker.ts"),
        file
      ),
      {
        cwd: source,
        timeout: 90_000,
        // Nothing that could reach a live service is passed on.
        env: { PATH: process.env.PATH, HOME: process.env.HOME } as unknown as NodeJS.ProcessEnv,
      }
    );
    const read = JSON.parse(readFileSync(out, "utf8")) as (number | null)[][];
    return read.map((series) => series.map((value) => value ?? NaN));
  } catch (error) {
    const said = (error as { stderr?: string }).stderr?.trim().split("\n").slice(-3).join(" ");
    throw new Error(said || String(error));
  } finally {
    rmSync(file, { force: true });
    rmSync(out, { force: true });
  }
}

interface Past {
  who: string;
  turns: number[];
  actual: (number | null)[];
  inputs: Inputs[];
}

async function readPast(sql: string): Promise<Past[]> {
  const { columns, rows } = await runRows(sql);
  for (const needed of ["who", "turn", "actual"])
    if (!columns.includes(needed)) throw new Error(`The history query must return ${needed}`);
  const past = new Map<string, Past>();
  for (const row of rows) {
    const cell = Object.fromEntries(columns.map((name, i) => [name, row[i]]));
    const { who, turn, actual, ...inputs } = cell;
    const one = past.get(String(who)) ?? { who: String(who), turns: [], actual: [], inputs: [] };
    one.turns.push(Number(turn));
    one.actual.push(typeof actual === "number" ? actual : null);
    one.inputs.push(Object.fromEntries(Object.entries(inputs).filter(([, v]) => v !== null)));
    past.set(one.who, one);
  }
  for (const one of past.values())
    if (one.turns.some((turn, i) => i > 0 && turn <= one.turns[i - 1]))
      throw new Error("Order the history query by who, then turn, with one row for each");
  return [...past.values()];
}

const round = (value: number) => (Number.isFinite(value) ? Number(value.toPrecision(5)) : null);

export async function testRule(input: unknown) {
  const test: RuleTest = ruleTestSchema.parse(input);
  const started = Date.now();
  const cases = casesOf(test);
  const past = test.history ? await readPast(test.history) : [];
  const still = Array.from({ length: test.turns }, () => test.calm);
  const runs: Inputs[][] = [
    still,
    ...cases.map(({ input: name, value }) =>
      still.map((calm, i) => (i < test.shockTurns ? { ...calm, [name]: value } : calm))
    ),
    ...past.map((one) => one.inputs.map((inputs) => ({ ...test.calm, ...inputs }))),
  ];
  const job = { read: test.read, carry: test.carry, runs };
  const commit = resolveCommit(test.ref);
  const { against } = test;
  const otherCommit = against ? resolveCommit(against.ref ?? "HEAD") : null;
  const [judged, other] = await Promise.all([
    answers(commit, { ...job, module: test.module, name: test.name }),
    otherCommit
      ? answers(otherCommit, {
          ...job,
          module: against?.module ?? test.module,
          name: against?.name ?? test.name,
        })
      : null,
  ]);
  const shocks = cases.map(({ input: name, value }, i) => {
    const mine = reactionOf(judged[0], judged[i + 1], test.shockTurns);
    const theirs = other ? reactionOf(other[0], other[i + 1], test.shockTurns) : null;
    return {
      shock: `${name} = ${value} for ${test.shockTurns} turns`,
      peak: round(mine.peak),
      low: round(mine.low),
      end: round(mine.end),
      furthestAtTurn: mine.atTurn,
      ...(theirs ? { otherPeak: round(theirs.peak), otherLow: round(theirs.low) } : {}),
      warnings: [...mine.problems, ...(theirs ? compareReactions(mine, theirs) : [])],
      path: judged[i + 1].filter((_, t) => t % 4 === 3).map(round),
    };
  });
  const offset = 1 + cases.length;
  const tracks: Track[] = past.map((one, i) => ({
    who: one.who,
    rows: one.turns.map((turn, t) => ({
      turn,
      actual: one.actual[t],
      judged: judged[offset + i][t],
      other: other ? other[offset + i][t] : null,
    })),
  }));
  return {
    judged: commit.slice(0, 10),
    against: otherCommit?.slice(0, 10) ?? null,
    calm: { start: round(judged[0][0]), end: round(judged[0][judged[0].length - 1]) },
    warnings: shocks.filter((row) => row.warnings.length > 0).length,
    shocks,
    history: tracks.length
      ? {
          about: "Middle of everyone in the query. The rule never sees the real figures.",
          everyone: tracks.length,
          middle: middleTrack(tracks).map((row) => ({
            turn: row.turn,
            actual: round(row.actual),
            judged: round(row.judged),
            ...(row.other === null ? {} : { other: round(row.other) }),
          })),
        }
      : null,
    seconds: (Date.now() - started) / 1000,
    tracks,
  };
}

if (require.main === module) {
  testRule(JSON.parse(readFileSync(process.argv[2], "utf8"))).then(
    ({ tracks: _tracks, ...result }) => console.log(JSON.stringify(result, null, 2)),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  );
}
