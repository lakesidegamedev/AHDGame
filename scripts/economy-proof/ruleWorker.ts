/** Runs one version of a game rule, inside a clean copy of that version. No database, no network. */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

type Inputs = Record<string, unknown>;
export interface RuleJob {
  module: string;
  name: string;
  read?: string;
  carry: Record<string, string>;
  /** Each run is one list of inputs per turn. The first carries its own starting values. */
  runs: Inputs[][];
  out: string;
}

const pick = (value: unknown, at: string | undefined): unknown =>
  (at ? at.split(".") : []).reduce<unknown>(
    (inner, key) => (inner as Record<string, unknown> | null | undefined)?.[key],
    value
  );

async function main() {
  const job = JSON.parse(readFileSync(process.argv[2], "utf8")) as RuleJob;
  const loaded = (await import(pathToFileURL(path.join(process.cwd(), job.module)).href)) as Record<
    string,
    unknown
  >;
  const rule = loaded[job.name];
  if (typeof rule !== "function")
    throw new Error(
      `${job.module} has no function ${job.name}. It has: ${Object.keys(loaded).join(", ")}`
    );
  const results = job.runs.map((turns) => {
    const carried: Inputs = {};
    return turns.map((inputs) => {
      const answer: unknown = rule(structuredClone({ ...inputs, ...carried }));
      for (const [input, from] of Object.entries(job.carry)) carried[input] = pick(answer, from);
      const read = pick(answer, job.read);
      return typeof read === "number" && Number.isFinite(read) ? read : null;
    });
  });
  writeFileSync(job.out, JSON.stringify(results));
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
);
