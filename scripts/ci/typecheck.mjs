import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeTypecheckConfigs } from "./typecheckPartition.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const tscBin = path.join(repoRoot, "node_modules/typescript/bin/tsc");
const tsgoBin = path.join(repoRoot, "node_modules/@typescript/native-preview/bin/tsgo");

const args = process.argv.slice(2);
const clean = args.includes("--clean");
const serial = args.includes("--serial");
const force = args.includes("--force");
const useLegacyTsc = args.includes("--tsc");
const forwardedArgs = args.filter(
  (arg) => arg !== "--clean" && arg !== "--serial" && arg !== "--force" && arg !== "--tsc"
);

const cacheDir = path.join(repoRoot, ".cache/typecheck");
const fileHashesPath = path.join(cacheDir, "file-hashes.json");
const stampsPath = path.join(cacheDir, "stamps.json");

export function canRunTsgo(binPath = tsgoBin) {
  // The launcher can exist even when npm omitted its optional native package.
  if (!fs.existsSync(binPath)) return false;
  return (
    spawnSync(process.execPath, [binPath, "--version"], {
      stdio: "ignore",
      timeout: 5000,
      windowsHide: true,
    }).status === 0
  );
}

export function resolveTypecheckEngine(options = {}) {
  const { forceTscFlag = false, envEngine = process.env.AHD_TYPECHECK_ENGINE, hasTsgo } = options;
  if (forceTscFlag || envEngine === "tsc" || !(hasTsgo ?? canRunTsgo())) {
    return "tsc";
  }
  return "tsgo";
}

/**
 * Decide whether the on-disk typecheck cache must be discarded before this run.
 * A cache written by an older version of this script carries no `engine` field,
 * so a missing value is treated as a mismatch rather than as a match. Otherwise
 * stamps produced by `tsc` would be trusted by a `tsgo` run (and the reverse).
 */
export function shouldResetCache({ clean = false, stampsEngine, engine }) {
  if (clean) return true;
  return stampsEngine !== engine;
}

function loadJson(filePath) {
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

const nextFileHashes = {};
let prevFileHashes = {};

function getFileSha256(relPath) {
  const absPath = path.join(repoRoot, relPath);
  if (!fs.existsSync(absPath)) return "MISSING";
  const stat = fs.statSync(absPath);
  const cached = prevFileHashes[relPath];
  if (
    cached &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.size === stat.size &&
    typeof cached.sha256 === "string"
  ) {
    return cached.sha256;
  }
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
  nextFileHashes[relPath] = { mtimeMs: stat.mtimeMs, size: stat.size, sha256 };
  return sha256;
}

function hashFileList(relPaths) {
  const hash = crypto.createHash("sha256");
  for (const rel of relPaths) {
    hash.update(rel);
    hash.update(":");
    hash.update(getFileSha256(rel));
    hash.update("\n");
  }
  return hash.digest("hex");
}

function listFilesRecursive(dirAbs, baseRel) {
  if (!fs.existsSync(dirAbs)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const childAbs = path.join(dirAbs, entry.name);
    const childRel = `${baseRel}/${entry.name}`;
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(childAbs, childRel));
    } else if (entry.isFile()) {
      out.push(childRel);
    }
  }
  return out;
}

function saveState(stamps) {
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(fileHashesPath, JSON.stringify(nextFileHashes), "utf8");
  fs.writeFileSync(stampsPath, JSON.stringify(stamps, null, 2), "utf8");
}

function buildNodeOptions(heapMb) {
  const existing = process.env.NODE_OPTIONS ?? "";
  if (/--max-old-space-size=\d+/.test(existing)) {
    return existing;
  }
  return existing ? `${existing} --max-old-space-size=${heapMb}` : `--max-old-space-size=${heapMb}`;
}

function runCompiler(engine, label, configPath, heapMb) {
  return new Promise((resolve) => {
    const start = Date.now();
    const binPath = engine === "tsgo" ? tsgoBin : tscBin;
    const env =
      engine === "tsgo"
        ? { ...process.env }
        : {
            ...process.env,
            NODE_OPTIONS: buildNodeOptions(heapMb),
          };
    const child = spawn(process.execPath, [binPath, "-p", configPath, ...forwardedArgs], {
      cwd: repoRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("close", (code, signal) => {
      const elapsedSec = ((Date.now() - start) / 1000).toFixed(2);
      resolve({
        label,
        code: code ?? 1,
        signal,
        elapsedSec,
        stdout,
        stderr,
      });
    });
  });
}

function printResult(result) {
  const header = `[typecheck:${result.label}] exit=${result.code} (${result.elapsedSec}s)`;
  if (result.code === 0) {
    process.stdout.write(`${header}\n`);
  } else {
    process.stderr.write(`${header}\n`);
  }
  if (result.stdout) {
    const stream = result.code === 0 ? process.stdout : process.stderr;
    stream.write(result.stdout.endsWith("\n") ? result.stdout : `${result.stdout}\n`);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr.endsWith("\n") ? result.stderr : `${result.stderr}\n`);
  }
}

/**
 * Compute tier-2 partition worker count based on compiler engine and host resources.
 * `tsgo` saturates cores internally, so keeping concurrency=1 below 32 GiB RAM caps
 * peak RSS around ~4.1-5.0 GiB without giving up CPU parallelism.
 */
export function computeTier2Concurrency(options = {}) {
  const {
    engine = "tsgo",
    serialFlag = serial,
    envConcurrency = process.env.TYPECHECK_CONCURRENCY,
    totalMemBytes = os.totalmem(),
    cpuCount = os.cpus().length,
  } = options;
  if (serialFlag) return 1;
  const override = Number(envConcurrency);
  if (Number.isInteger(override) && override > 0) return override;
  const memGb = totalMemBytes / 1024 ** 3;
  if (engine === "tsgo") {
    if (memGb < 32) return 1;
    return Math.max(1, Math.min(2, Math.floor((memGb - 8) / 5)));
  }
  const cpuCap = Math.max(1, cpuCount - 1);
  const memCap = Math.max(1, Math.floor((memGb - 2) / 3.5));
  return Math.max(1, Math.min(4, cpuCap, memCap));
}

export async function runPool(jobs, concurrency, onEachDone) {
  let nextIdx = 0;
  let failed = false;
  const results = new Array(jobs.length);

  async function worker() {
    while (!failed && nextIdx < jobs.length) {
      const idx = nextIdx;
      nextIdx += 1;
      const job = jobs[idx];
      const result = await job.run();
      if (result.code !== 0) failed = true;
      results[idx] = { job, result };
      await onEachDone(job, result);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, jobs.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function main() {
  const engine = resolveTypecheckEngine({ forceTscFlag: useLegacyTsc });
  // Always name the engine: a silent fallback to tsc and a real tsgo run look
  // identical in the log otherwise, so a regression in the fast path is invisible.
  process.stdout.write(`[typecheck] engine=${engine}\n`);
  let stamps = clean ? {} : loadJson(stampsPath);
  if (shouldResetCache({ clean, stampsEngine: stamps.engine, engine })) {
    fs.rmSync(cacheDir, { recursive: true, force: true });
    stamps = {};
  }
  prevFileHashes = loadJson(fileHashesPath);
  Object.assign(nextFileHashes, prevFileHashes);
  stamps.engine = engine;

  const { partition, configPaths } = writeTypecheckConfigs(repoRoot);
  const useStamps = !force && forwardedArgs.length === 0;

  const baseFiles = [
    "tsconfig.json",
    "package-lock.json",
    "scripts/ci/typecheck.mjs",
    "scripts/ci/typecheckPartition.mjs",
    ...partition.ambientDtsFiles,
  ];
  const baseHash = hashFileList(baseFiles);

  const libStamp = hashFileList([
    ".cache/typecheck/tsconfig.lib.json",
    ...partition.libFiles,
    ...partition.libJsonFiles,
  ]);
  const fullLibStamp = crypto.createHash("sha256").update(`${baseHash}:${libStamp}`).digest("hex");

  const dtsDirAbs = path.join(cacheDir, "dts");
  const libBuildInfoAbs = path.join(cacheDir, "lib.tsbuildinfo");

  if (
    useStamps &&
    stamps.lib === fullLibStamp &&
    fs.existsSync(libBuildInfoAbs) &&
    fs.existsSync(dtsDirAbs)
  ) {
    process.stdout.write("[typecheck:lib] cached (0.00s)\n");
  } else {
    // Clear the previous passing stamp before emitting so a failed tsc run
    // never leaves stale declarations on disk behind an older hash.
    delete stamps.lib;
    saveState(stamps);
    const libResult = await runCompiler(engine, "lib", configPaths["tsconfig.lib.json"], 6144);
    printResult(libResult);
    if (libResult.code !== 0) {
      saveState(stamps);
      process.exit(libResult.code);
    }
    stamps.lib = fullLibStamp;
    saveState(stamps);
  }

  const dtsRelFiles = listFilesRecursive(dtsDirAbs, ".cache/typecheck/dts").sort();
  const dtsHash = hashFileList(dtsRelFiles);
  const appFilesHash = hashFileList(partition.appFiles);
  const sharedHelpersHash = hashFileList(partition.sharedTestHelperFiles);

  const tier2Common = `${baseHash}:${dtsHash}:${appFilesHash}`;
  const testsCommon = `${tier2Common}:${sharedHelpersHash}`;

  const tier2Specs = [
    {
      name: "app",
      configPath: configPaths["tsconfig.app.json"],
      buildInfoPath: path.join(cacheDir, "app.tsbuildinfo"),
      stamp: crypto
        .createHash("sha256")
        .update(`${tier2Common}:${hashFileList([".cache/typecheck/tsconfig.app.json"])}`)
        .digest("hex"),
    },
    {
      name: "tests-app",
      configPath: configPaths["tsconfig.tests-app.json"],
      buildInfoPath: path.join(cacheDir, "tests-app.tsbuildinfo"),
      stamp: crypto
        .createHash("sha256")
        .update(
          `${testsCommon}:${hashFileList([".cache/typecheck/tsconfig.tests-app.json", ...partition.testsAppFiles])}`
        )
        .digest("hex"),
    },
    {
      name: "tests-lib-a",
      configPath: configPaths["tsconfig.tests-lib-a.json"],
      buildInfoPath: path.join(cacheDir, "tests-lib-a.tsbuildinfo"),
      stamp: crypto
        .createHash("sha256")
        .update(
          `${testsCommon}:${hashFileList([".cache/typecheck/tsconfig.tests-lib-a.json", ...partition.testsLibAFiles])}`
        )
        .digest("hex"),
    },
    {
      name: "tests-lib-b",
      configPath: configPaths["tsconfig.tests-lib-b.json"],
      buildInfoPath: path.join(cacheDir, "tests-lib-b.tsbuildinfo"),
      stamp: crypto
        .createHash("sha256")
        .update(
          `${testsCommon}:${hashFileList([".cache/typecheck/tsconfig.tests-lib-b.json", ...partition.testsLibBFiles])}`
        )
        .digest("hex"),
    },
  ];

  const pendingJobs = [];
  for (const spec of tier2Specs) {
    if (useStamps && stamps[spec.name] === spec.stamp && fs.existsSync(spec.buildInfoPath)) {
      process.stdout.write(`[typecheck:${spec.name}] cached (0.00s)\n`);
    } else {
      pendingJobs.push({
        spec,
        run: () => runCompiler(engine, spec.name, spec.configPath, 6144),
      });
    }
  }

  if (pendingJobs.length === 0) {
    saveState(stamps);
    return;
  }

  const concurrency = computeTier2Concurrency({ engine });
  const outcomes = await runPool(pendingJobs, concurrency, async (job, result) => {
    printResult(result);
    if (result.code === 0) {
      stamps[job.spec.name] = job.spec.stamp;
      saveState(stamps);
    }
  });

  saveState(stamps);
  const failedOutcome = outcomes.find((entry) => entry && entry.result.code !== 0);
  if (failedOutcome) {
    process.exit(failedOutcome.result.code);
  }
}

const isMainEntry =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainEntry) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
