/**
 * The Lab, an MCP server: statistics, quick checks, the long view and full proofs. Long
 * jobs hand back an id at once and carry on by themselves.
 *
 * Speaks over stdio, or over HTTP on this machine only with `--http <port>` and
 * a token in the file named by ECONOMY_PROOF_TOKEN_FILE.
 *
 * Speaks newline-delimited JSON-RPC directly, as scripts/sim/localWorldsimMcp.ts
 * does, so the repository needs no MCP dependency.
 */
import { spawn } from "node:child_process";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, openSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { connectLocal, listWorlds } from "./prove";
import { quickSpecSchema } from "./rules/quickRules";
import { ruleTestSchema } from "./rules/ruleTestRules";
import { proofSpecSchema } from "./rules/specRules";
import { addLesson } from "./lessons";
import { outlookReport, outlookSchema } from "./outlook";
import { changeForecastSchema } from "./changeForecast";
import { pathSchema } from "./pricePath";
import { testRule } from "./ruleTest";
import { scanGame, scanSchema } from "./scan";
import { describeData, modelSchema, querySchema, runModel, runQuery } from "./statistics";
import { folder, readJson, REPOSITORY, writeJson } from "./store";
import { scoreboard } from "./scoreboard";
import { voteSchema } from "./votes";

const idSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(60)
    .refine((id) => path.basename(id) === id && !id.startsWith("."), "Not a proof id"),
});

interface RunState {
  status: "running" | "done" | "failed";
  pid?: number;
  message?: string;
  finding?: string;
}

function alive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A run whose process has gone is reported as failed, never as still running. */
function stateOf(id: string): RunState {
  const state = readJson<RunState>(path.join(folder("runs"), id, "state.json"));
  if (!state) return { status: "failed", message: "This proof never started. See run.log" };
  if (state.status === "running" && !alive(state.pid))
    return { status: "failed", message: `The run stopped during: ${state.message}. See run.log` };
  return state;
}

const runIds = () => readdirSync(folder("runs")).sort();

/** Each proof already uses several cores, so agents take turns instead of piling up. */
const MOST_AT_ONCE = 2;

const isQuick = (id: string) => id.startsWith("quick-");
const isPath = (id: string) => id.startsWith("path-");
const isVotes = (id: string) => id.startsWith("votes-");
const isChange = (id: string) => id.startsWith("change-");
const isShort = (id: string) => isQuick(id) || isPath(id) || isVotes(id) || isChange(id);
const scriptOf = (id: string) =>
  isQuick(id)
    ? "quick.ts"
    : isPath(id)
      ? "pricePath.ts"
      : isVotes(id)
        ? "votes.ts"
        : isChange(id)
          ? "changeForecast.ts"
          : "prove.ts";

/** Starts the job on its own, so it outlives this server and the call that asked for it. */
function launch(id: string, request: string) {
  const running = runIds().filter(
    (run) => run !== id && isShort(run) === isShort(id) && stateOf(run).status === "running"
  );
  if (running.length >= MOST_AT_ONCE)
    throw new Error(`Already running: ${running.join(", ")}. Start this one when one finishes`);
  const directory = folder("runs", id);
  const log = openSync(path.join(directory, "run.log"), "a");
  const child = spawn(
    process.execPath,
    [
      path.join(REPOSITORY, "node_modules/tsx/dist/cli.mjs"),
      path.join(__dirname, scriptOf(id)),
      request,
      isShort(id) ? directory : id,
    ],
    { cwd: REPOSITORY, detached: true, stdio: ["ignore", log, log] }
  );
  writeJson(path.join(directory, "state.json"), {
    status: "running",
    message: "Starting",
    pid: child.pid,
  });
  child.unref();
}

const empty = z.object({}).strict();
const dataSchema = z
  .object({
    /** Tables to show every column of. Leave out for the list of tables. */
    tables: z.array(z.string().max(60)).max(6).optional(),
  })
  .strict();
const refreshSchema = z
  .object({
    /** Tables to load again. Leave out for all of them, which takes a few minutes. */
    tables: z.array(z.string().max(60)).max(100).optional(),
  })
  .strict();

/** Holds the call open for a short job, then hands back its id if it is still going. */
async function shortJob(kind: "quick" | "path" | "votes" | "change", spec: unknown) {
  const id = `${kind}-${randomUUID().slice(0, 8)}`;
  const file = path.join(folder("runs", id), "spec.json");
  writeJson(file, spec);
  launch(id, file);
  const until = Date.now() + PATIENCE_MS;
  while (Date.now() < until && stateOf(id).status === "running")
    await new Promise((resolve) => setTimeout(resolve, 500));
  return report(id) ?? { id, ...stateOf(id), next: "Call economy_proof_result with this id." };
}

/** How long a quick check may hold the call open before its id is returned instead. */
const PATIENCE_MS = 45_000;

function report(id: string): string | null {
  const file = path.join(folder("runs"), id, "report.md");
  return stateOf(id).status === "done" && existsSync(file) ? readFileSync(file, "utf8") : null;
}

const lessonSchema = z
  .object({
    /** What the next agent should do differently, in one sentence. */
    text: z.string().min(15).max(300),
    metrics: z.array(z.string().max(80)).max(10).default([]),
    /** What showed it: a run id, a turn, a pull request. */
    evidence: z.string().min(5).max(200),
  })
  .strict();

const tools = {
  economy_data: {
    description:
      "The tables ready for questions, across economy, money, politics, war and game health. Name tables to see every column, its range and how much is missing. Start here before economy_query or economy_model.",
    schema: dataSchema,
    run: async ({ tables }: z.infer<typeof dataSchema>) => describeData(tables),
  },
  economy_data_refresh: {
    description:
      "Load the live game's current figures again. Read only. Do it once at the start of an audit; check game_scan's dataFromTurn first.",
    schema: refreshSchema,
    async run({ tables }: z.infer<typeof refreshSchema>) {
      const { pullDatasets } = await import("./datasets");
      return pullDatasets(tables);
    },
  },
  game_scan: {
    description:
      'Copied figures, so say which turn they come from (dataFromTurn). Runs every known check for faults, odd figures and possible exploits over the whole game in seconds. "wrong" breaks a rule, "look" needs judgement. Each finding shows how many there were last time. A check listed under couldNotRun has not passed.',
    schema: scanSchema,
    run: scanGame,
  },
  game_rule_test: {
    description:
      "Tests one rule of the game on its own, in seconds: shocks each input, compares it with another version, and can replay it along real history. Give the file under src/lib and the exported function name, plus calm inputs. Works for any function that takes one object: inflation, approval, votes, combat, prices. Use a query returning who, turn, actual and the input columns as history. Always test a rule that ships switched off by naming the new function directly.",
    schema: ruleTestSchema,
    async run(input: unknown) {
      const { tracks: _tracks, ...result } = await testRule(input);
      return result;
    },
  },
  economy_query: {
    description:
      "One SELECT (DuckDB SQL) over the tables. Aggregate in SQL: at most 60 rows come back, so never page through raw rows to judge the economy.",
    schema: querySchema,
    run: (input: unknown) => runQuery(querySchema.parse(input)),
  },
  economy_model: {
    description:
      "Runs a regression on up to millions of rows and returns estimates, clustered standard errors, ranges and stability checks. Fixed effects, instruments, Poisson and logit are supported. Use it for any claim about what drives the economy, elections or votes.",
    schema: modelSchema,
    run: (input: unknown) => runModel(modelSchema.parse(input)),
  },
  economy_quick_check: {
    description:
      'In about a minute, or a few the first time a version of the code is used. Its answer is likely or unlikely, never proven. It proves the most an economy could deliver, solves the next market with and without a change, and looks for broken rules. The change can be a branch or pull request (proposedRef, such as "#1234"), gameConfig settings (config), or a what-if with no code (change). Every figure in change multiplies the present value, so 1.25 is a quarter more: capacity by sector or recipe, inputUse by good, outsideOrders by good (government, investment and other orders that are not from plants or shoppers), householdCash. With none of them it reports the limits of the worlds as they are, which is the check to run on a new seed.',
    schema: quickSpecSchema,
    run: (spec: unknown) => shortJob("quick", spec),
  },
  change_forecast: {
    description:
      "What a change would do to the economy before anybody plays it, and without a world simulation. Carries the game's real market rules forward twice from the same world, with the change and without it, and gives the gap in sales, profit, wages, prices, shortages and what shoppers get, by industry and good, and what families in each country get. The change can be a branch, merged commit or pull request (proposedRef alone compares it with the code it was made on), gameConfig settings (config), or a what-if with no code (change), as in economy_quick_check. Set from to a past turn listed by forecast_scoreboard to test a change from before it went live. Quick by default: one real turn on each side, then a small model, good as a first look at the next few turns. Set speed to full for the game's own solver before leaning on an answer, about ten minutes on a fresh world and up to half an hour on live. Shows how earlier forecasts at the same speed turned out. Each figure says how often earlier calls like it came true. For a change to voting rules use election_forecast.",
    schema: changeForecastSchema,
    run: (spec: unknown) => shortJob("change", spec),
  },
  economy_price_path: {
    description:
      "Where the price of every good goes over the next turns, solving the real market turn by turn with stock carried over, all capacity already ordered added as it is finished, and building work ending when those orders do. Also gives sales, wages and profit for the whole economy. About half a minute a turn. Try a change, settings or a branch to see how the path moves. Every plain path is kept and marked against the real game. Set from to a past turn listed by forecast_scoreboard to replay history.",
    schema: pathSchema,
    run: (spec: unknown) => shortJob("path", spec),
  },
  election_forecast: {
    description:
      "Who wins every open election, before or during voting, from the live game as it is now and without playing a turn. Draws 400 possible endings and gives the chance of winning each race, seats by party with an 80% range, and the chance of most seats and of a majority in each chamber, counting seats not up. The US president is counted by electoral votes. Where voting has not opened, the game's own rules close the primaries and count votes on what voters think today. Takes a few minutes. Narrow it with country, kind or within (turns). Try a branch or pull request (ref) or gameConfig settings (config) to see who a change to the voting rules would elect. Each plain forecast is kept and marked once its races are decided.",
    schema: voteSchema,
    run: (spec: unknown) => shortJob("votes", spec),
  },
  economy_long_view: {
    description:
      "Where the economy is heading a day, three days, a week and two weeks from now, in seconds: GDP, population, household cash, government debt, tax income, spending, trade volume, company value, prices, inflation and more, for every country or good, with ranges. Leave figures out for a summary. Each figure carries its own record from past starts, and no direction is given where nothing beats guessing no change.",
    schema: outlookSchema,
    run: outlookReport,
  },
  forecast_scoreboard: {
    description:
      "How well each way of forecasting has really done, replayed from past turns and compared with guessing that nothing changes, or that the same party wins again. Look here before you trust or quote any forecast. Also lists the past turns a price path can start from.",
    schema: empty,
    run: scoreboard,
  },
  economy_lesson: {
    description:
      "Save something learned the hard way, for the next person, such as a prediction that turned out wrong and why. Later quick checks on the same figures show it.",
    schema: lessonSchema,
    run: async (lesson: z.infer<typeof lessonSchema>) => addLesson(lesson),
  },
  economy_proof_start: {
    description:
      "Prove or refute an economy balance change on the live world and fresh seeds, without a world simulation. Heavy, and can take over an hour: start one only when a person asks for it. Name the proposed code (proposedRef: a pushed or local branch or commit), a gameConfig setting (config), or both, plus the measurable claims it must meet. Returns an id; read the answer with economy_proof_result.",
    schema: proofSpecSchema,
    async run(spec: unknown) {
      const id = `${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
      const file = path.join(folder("runs", id), "spec.json");
      writeJson(file, spec);
      launch(id, file);
      return { id, next: "Call economy_proof_result with this id." };
    },
  },
  economy_proof_result: {
    description:
      "Progress of a proof, or its finished report. The finding is proven, refuted or not shown. Not shown is not a pass.",
    schema: idSchema,
    async run({ id }: z.infer<typeof idSchema>) {
      return report(id) ?? { id, ...stateOf(id) };
    },
  },
  economy_proof_list: {
    description: "Recent proofs and the cached worlds they run on, with each world's turn and age.",
    schema: empty,
    async run() {
      const client = await connectLocal();
      try {
        const ids = runIds().slice(-20).reverse();
        return {
          proofs: ids.map((id) => ({
            id,
            ...stateOf(id),
            question: readJson<{ question?: string }>(path.join(folder("runs"), id, "spec.json"))
              ?.question,
          })),
          worlds: await listWorlds(client),
        };
      } finally {
        await client.close();
      }
    },
  },
  economy_proof_refresh_live: {
    description:
      "Replace the cached live world with the current one, in a few minutes. Reads the economy's tables between turns and never writes to the source. Not needed before every proof; do it when the live economy has changed. A proof still using the old copy stops with an error.",
    schema: empty,
    async run() {
      const id = "refresh-live";
      if (stateOf(id).status === "running") throw new Error("A refresh is already running");
      launch(id, "--refresh-live");
      return { id, next: "Call economy_proof_result with this id." };
    },
  },
} as const;

interface Request {
  id?: string | number | null;
  method: string;
  params?: { name?: string; arguments?: unknown; protocolVersion?: string };
}

async function callTool(name: string | undefined, args: unknown) {
  const tool = Object.entries(tools).find(([key]) => key === name)?.[1];
  if (!tool) throw new Error(`Unknown tool ${name}`);
  const parsed = tool.schema.parse(args ?? {});
  const result = await (tool.run as (input: unknown) => Promise<unknown>)(parsed);
  return typeof result === "string" ? result : JSON.stringify(result, null, 2);
}

async function answer(request: Request): Promise<unknown> {
  switch (request.method) {
    case "initialize":
      return {
        protocolVersion: request.params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "lab", version: "1.0.0" },
      };
    case "ping":
      return {};
    case "tools/list":
      return {
        tools: Object.entries(tools).map(([name, tool]) => ({
          name,
          description: tool.description,
          inputSchema: z.toJSONSchema(tool.schema, { io: "input" }),
        })),
      };
    case "tools/call":
      try {
        const text = await callTool(request.params?.name, request.params?.arguments);
        return { content: [{ type: "text", text }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { isError: true, content: [{ type: "text", text: message }] };
      }
    default:
      throw new Error(`Unsupported method ${request.method}`);
  }
}

const send = (message: object) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");

async function respond(request: Request): Promise<object> {
  try {
    return { jsonrpc: "2.0", id: request.id, result: await answer(request) };
  } catch (error) {
    return { jsonrpc: "2.0", id: request.id, error: { code: -32601, message: String(error) } };
  }
}

function serveStdio() {
  createInterface({ input: process.stdin }).on("line", async (line) => {
    if (!line.trim()) return;
    let request: Request;
    try {
      request = JSON.parse(line) as Request;
    } catch {
      send({ id: null, error: { code: -32700, message: "Not valid JSON" } });
      return;
    }
    if (request.id !== undefined) send(await respond(request));
  });
}

const MOST_BODY = 200_000;

function serveHttp(port: number) {
  const tokenFile = process.env.ECONOMY_PROOF_TOKEN_FILE;
  const token = tokenFile ? readFileSync(tokenFile, "utf8").trim() : "";
  if (token.length < 24) throw new Error("ECONOMY_PROOF_TOKEN_FILE must name a file with a token");
  const expected = Buffer.from(`Bearer ${token}`);
  createServer((request, response) => {
    const reply = (status: number, body?: object) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body ? JSON.stringify(body) : undefined);
    };
    const given = Buffer.from(request.headers.authorization ?? "");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return reply(401);
    if (request.method !== "POST" || request.url !== "/mcp") return reply(405);
    let body = "";
    request.on("data", (part) => {
      body += part;
      if (body.length > MOST_BODY) request.destroy();
    });
    request.on("end", async () => {
      let parsed: Request;
      try {
        parsed = JSON.parse(body) as Request;
      } catch {
        return reply(400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Not valid JSON" },
        });
      }
      if (parsed.id === undefined) return reply(202);
      reply(200, await respond(parsed));
    });
    // Reachable from this machine only.
  }).listen(port, "127.0.0.1", () => console.error(`Lab on port ${port}`));
}

const http = process.argv.indexOf("--http");
if (http > 0) serveHttp(Number(process.argv[http + 1]));
else serveStdio();
