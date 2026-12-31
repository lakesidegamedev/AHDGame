/**
 * Economy proof MCP over stdio. A proof takes a while, so `economy_proof_start`
 * hands back an id at once and the run carries on by itself.
 *
 * Speaks newline-delimited JSON-RPC directly, as scripts/sim/localWorldsimMcp.ts
 * does, so the repository needs no MCP dependency.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, openSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { connectLocal, listWorlds } from "./prove";
import { proofSpecSchema } from "./rules/specRules";
import { folder, readJson, REPOSITORY, writeJson } from "./store";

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

/** Starts prove.ts on its own, so it outlives this server and the call that asked for it. */
function launch(id: string, request: string) {
  const running = runIds().filter((run) => run !== id && stateOf(run).status === "running");
  if (running.length >= MOST_AT_ONCE)
    throw new Error(`Already running: ${running.join(", ")}. Start this one when one finishes`);
  const directory = folder("runs", id);
  const log = openSync(path.join(directory, "run.log"), "a");
  const child = spawn(
    process.execPath,
    [
      path.join(REPOSITORY, "node_modules/tsx/dist/cli.mjs"),
      path.join(__dirname, "prove.ts"),
      request,
      id,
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

const tools = {
  economy_proof_start: {
    description:
      "Prove or refute an economy balance change on the live world and fresh seeds, without a world simulation. Name the proposed code (proposedRef: a pushed or local branch or commit), a gameConfig setting (config), or both, plus the measurable claims it must meet. Returns an id; read the answer with economy_proof_result.",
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
      const state = stateOf(id);
      const report = path.join(folder("runs"), id, "report.md");
      return state.status === "done" && existsSync(report)
        ? readFileSync(report, "utf8")
        : { id, ...state };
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
        serverInfo: { name: "economy-proof", version: "1.0.0" },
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

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  let request: Request;
  try {
    request = JSON.parse(line) as Request;
  } catch {
    send({ id: null, error: { code: -32700, message: "Not valid JSON" } });
    return;
  }
  if (request.id === undefined) return;
  try {
    send({ id: request.id, result: await answer(request) });
  } catch (error) {
    send({ id: request.id, error: { code: -32601, message: String(error) } });
  }
});
