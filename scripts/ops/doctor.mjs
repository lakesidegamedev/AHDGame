import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "dotenv";

function readLocalEnv(cwd, exportedEnv) {
  const values = {};
  const loaded = [];
  const unreadable = [];

  for (const file of [".env", ".env.local"]) {
    try {
      Object.assign(values, parse(readFileSync(join(cwd, file), "utf8")));
      loaded.push(file);
    } catch (error) {
      if (error.code !== "ENOENT") unreadable.push(file);
    }
  }

  const check = ".env / .env.local";
  const row = unreadable.length
    ? [check, "WARN", `Could not read ${unreadable.join(", ")}`]
    : loaded.length
      ? [check, "PASS", loaded.join(", ")]
      : [check, "WARN", "MISSING (exported variables are supported)"];

  return { env: { ...values, ...exportedEnv }, row };
}

function checkEnv(name, value, minLength = 1) {
  if (!value) return [name, "FAIL", "MISSING"];
  if (value.length < minLength) return [name, "FAIL", `LENGTH ${value.length} (min ${minLength})`];
  return [name, "PASS", "SET"];
}

async function checkMongo(uri, skipDb) {
  const check = "MongoDB ping";
  if (skipDb) return [check, "SKIP", "Disabled by --skip-db or CI=true"];
  if (!uri) return [check, "SKIP", "MISSING connection URI"];

  try {
    const { MongoClient } = await import("mongodb");
    const client = new MongoClient(uri, {
      connectTimeoutMS: 3_000,
      serverSelectionTimeoutMS: 3_000,
      // Suppress driver diagnostics even when MongoDB logging is enabled in the shell.
      mongodbLogPath: { write: () => undefined },
    });
    try {
      await client.db("admin").command({ ping: 1 }, { timeoutMS: 3_000 });
    } finally {
      await client.close();
    }
    return [check, "PASS", "Reachable"];
  } catch {
    return [check, "WARN", "Ping failed. Check the MongoDB URI and server."];
  }
}

function formatChecklist(rows) {
  const checkWidth = Math.max(...rows.map(([check]) => check.length));
  const formatRow = ([check, status, detail]) =>
    `${check.padEnd(checkWidth)}  ${status.padEnd(6)}  ${detail}`;
  const lines = [
    formatRow(["Check", "Status", "Details"]),
    formatRow(["-".repeat(checkWidth), "------", "-------"]),
    ...rows.map(formatRow),
  ];
  return `${lines.join("\n")}\n`;
}

export async function runDoctor({ cwd, exportedEnv, args }) {
  const { env, row: envFileRow } = readLocalEnv(cwd, exportedEnv);
  const nodeVersion = process.versions.node;
  const supportedNode = Number(nodeVersion.split(".")[0]) >= 22;
  const cargo = spawnSync("cargo", ["--version"], {
    cwd,
    env: exportedEnv,
    stdio: "ignore",
    timeout: 3_000,
  });
  const cargoAvailable = cargo.status === 0;
  const mongoUri = env.MONGODB_URI || env.MONGO_URL;
  const skipDb = args.includes("--skip-db") || env.CI === "true";

  const rows = [
    ["Node.js", supportedNode ? "PASS" : "FAIL", `v${nodeVersion} (requires >=22)`],
    ["Cargo (optional)", cargoAvailable ? "PASS" : "WARN", cargoAvailable ? "SET" : "MISSING"],
    envFileRow,
    checkEnv("MONGODB_URI / MONGO_URL", mongoUri),
    checkEnv("AUTH_SECRET", env.AUTH_SECRET, 16),
    checkEnv("ADMIN_REGISTRATION_KEY", env.ADMIN_REGISTRATION_KEY),
    checkEnv("CRON_SECRET", env.CRON_SECRET),
    await checkMongo(mongoUri, skipDb),
  ];

  return {
    output: formatChecklist(rows),
    exitCode: rows.some(([, status]) => status === "FAIL") ? 1 : 0,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { output, exitCode } = await runDoctor({
    cwd: process.cwd(),
    exportedEnv: process.env,
    args: process.argv.slice(2),
  });
  process.stdout.write(output);
  process.exitCode = exitCode;
}
