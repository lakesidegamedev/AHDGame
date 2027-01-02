/**
 * Carries a market forward with the small model in `model/`, in seconds. It keeps every plant
 * and the game's own pricing and planning rules, but clears each good once as a pool.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { MongoClient } from "mongodb";
import { readMarketTurn } from "./marketTurn";
import { modelInputOf } from "./modelInput";
import type { Walk } from "./pricePath";
import { savedMarket } from "./quick";
import type { ForecastTurn } from "./rules/changeRules";
import { quickTurns, type ModelAnswer } from "./rules/quickPathRules";
import { folder } from "./store";

const MODEL = path.join(__dirname, "model");

/** Builds the model the first time each version of it is used. */
function program(): string {
  const sources = readdirSync(path.join(MODEL, "src")).sort();
  const hash = createHash("sha256");
  for (const file of ["Cargo.toml", "Cargo.lock", ...sources.map((name) => `src/${name}`)])
    hash.update(readFileSync(path.join(MODEL, file)));
  const target = path.join(folder("model"), hash.digest("hex").slice(0, 16));
  if (existsSync(target)) return target;
  const build = folder("model-build");
  // A service starts without the shell's path, so say where Rust usually lives.
  const PATH = `${process.env.PATH ?? ""}:${path.join(homedir(), ".cargo", "bin")}`;
  execFileSync("cargo", ["build", "--release", "--locked", "-j", "2"], {
    cwd: MODEL,
    env: { ...process.env, PATH, CARGO_TARGET_DIR: build },
    stdio: ["ignore", "ignore", "inherit"],
  });
  copyFileSync(path.join(build, "release", "economy-model"), `${target}.${process.pid}`);
  renameSync(`${target}.${process.pid}`, target);
  return target;
}

const ask = (input: unknown) =>
  new Promise<ModelAnswer>((resolve, reject) => {
    const child = spawn(program(), [], { stdio: ["pipe", "pipe", "inherit"] });
    const parts: Buffer[] = [];
    child.stdout.on("data", (part: Buffer) => parts.push(part));
    child.on("error", reject);
    // A model that stops early closes its input first. The exit code says why.
    child.stdin.on("error", () => {});
    child.on("close", (code) =>
      code === 0
        ? resolve(JSON.parse(Buffer.concat(parts).toString("utf8")) as ModelAnswer)
        : reject(new Error(`The quick model stopped with code ${code}`))
    );
    child.stdin.end(JSON.stringify(input));
  });

/** Plays one real turn, then lets the model carry on from it. */
export async function quickPath(client: MongoClient, walk: Walk): Promise<ForecastTurn[]> {
  const { world, commit, source, config, turns, orders } = walk;
  const market = await savedMarket(client, world, commit, source, config, 0);
  return quickTurns(await ask(modelInputOf(readMarketTurn(market.file), turns, orders)));
}
