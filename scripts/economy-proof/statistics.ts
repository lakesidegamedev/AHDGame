/** Sends queries and regressions to the estimator, and remembers which were asked. */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { PYTHON } from "./datasets";
import { folder } from "./store";

const LIMIT_MS = 110_000;
const sql = z.string().min(8).max(6000);

export const querySchema = z.object({ sql }).strict();

export const modelSchema = z
  .object({
    /** What is being asked, in one sentence, written before seeing the answer. */
    question: z.string().min(10).max(400),
    /** One SELECT giving the rows to model. Keep a "turn" column so stability can be checked. */
    sql,
    /** fixest style: "log(income) ~ log(headcount) | firm + turn", or with an instrument "y ~ 1 | fe | x ~ z". */
    formula: z.string().min(3).max(600),
    /** Column whose rows move together, such as "firm" or "race". */
    cluster: z.string().max(60).optional(),
    family: z.enum(["ols", "poisson", "logit"]).default("ols"),
  })
  .strict();

function ask(request: object, data = folder("data")): Promise<Record<string, unknown>> {
  if (!existsSync(PYTHON))
    throw new Error("The statistics tools are not installed. Run scripts/economy-proof/setup.sh");
  return new Promise((resolve, reject) => {
    const child = spawn(
      PYTHON,
      ["-I", "-B", path.join(__dirname, "stats", "estimate.py"), "run", data],
      {
        stdio: ["pipe", "pipe", "pipe"],
        // Left alone, the maths library starts a thread for every core of a shared machine.
        env: { PATH: process.env.PATH, OPENBLAS_NUM_THREADS: "1" } as never,
      }
    );
    let out = "";
    let failed = "";
    child.stdout.on("data", (part) => (out += part));
    child.stderr.on("data", (part) => (failed = (failed + part).slice(-1000)));
    const limit = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("That took over two minutes. Select fewer rows or turns"));
    }, LIMIT_MS);
    const stop = () => child.kill("SIGKILL");
    process.once("exit", stop);
    child.on("error", reject);
    // Not "exit", which can come before the last of the answer has been read.
    child.on("close", (code) => {
      clearTimeout(limit);
      process.off("exit", stop);
      if (code !== 0) return reject(new Error(`The estimator stopped: ${failed}`));
      const answer = JSON.parse(out) as Record<string, unknown>;
      if (typeof answer.error === "string") reject(new Error(answer.error));
      else resolve(answer);
    });
    child.stdin.end(JSON.stringify(request));
  });
}

const LOG = () => path.join(folder("stats"), "models.jsonl");
const DAY = 86_400_000;

/** Models asked in the last week. The more that are tried, the more find something by luck. */
function recentModels(): number {
  if (!existsSync(LOG())) return 0;
  return readFileSync(LOG(), "utf8")
    .split("\n")
    .filter((line) => line && Date.now() - Date.parse(JSON.parse(line).at) < 7 * DAY).length;
}

export const describeData = (tables?: readonly string[]) => ask({ kind: "describe", tables });
const worldsIn = (kind: string): string[] =>
  readdirSync(folder(kind)).map((name) => path.join(folder(kind), name, "data"));
/** Tables of worlds that are over, one folder each, kept to learn from. */
export const pastWorlds = () => worldsIn("past");
/** Tables of finished world simulations, one folder each. */
export const simulatedWorlds = () => worldsIn("sims");
export const runRows = (query: string, data?: string) =>
  ask({ kind: "rows", sql: query }, data) as Promise<{ columns: string[]; rows: unknown[][] }>;
/** Expected moves of one figure read from the others, by distance, turn and country or good. */
export const runJoint = (request: object) =>
  ask({ kind: "joint", past: pastWorlds(), ...request }) as Promise<{
    moves: Record<string, Record<string, Record<string, number>>>;
  }>;
export const runChecks = (checks: readonly { id: string; sql: string }[]) =>
  ask({ kind: "checks", checks }) as Promise<{
    results: Record<string, { found?: number; examples?: object[]; error?: string }>;
  }>;
export const stuckFigures = () =>
  ask({ kind: "stuck" }) as Promise<{
    stuck: { table: string; field: string; value: unknown; rows: number }[];
  }>;
export const runQuery = (input: z.infer<typeof querySchema>) => ask({ kind: "query", ...input });

export async function runModel(input: z.infer<typeof modelSchema>) {
  const answer = await ask({ kind: "model", ...input });
  appendFileSync(LOG(), `${JSON.stringify({ at: new Date().toISOString(), ...input, answer })}\n`);
  const tried = recentModels();
  return {
    ...answer,
    modelsThisWeek: tried,
    howToRead: [
      `With ${tried} models tried this week, treat p above ${(0.05 / tried).toPrecision(1)} as a lead to check, not a finding.`,
      "holds: whether the estimate also shows up in the earlier turns, the later turns and without extreme rows. False means do not rely on it.",
      "This is association unless the change was random, staggered, or instrumented. Say what else could explain it.",
    ],
  };
}
