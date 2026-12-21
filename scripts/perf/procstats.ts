/**
 * AHD Project Svelte ProcStats report and budget gate.
 *
 * Captures codebase surface, root eager client graph, built client JS chunks,
 * public asset footprint, TypeScript/Vitest partition sizes, and optional live
 * process memory telemetry.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { scanRepo as scanBuildSurface } from "../architecture/buildSurfaceRatchet";
import { scanRepo as scanCircularImports } from "../architecture/circularImportRatchet";
import { findTurnMongoLoops } from "../architecture/turnMongoLoops";
import { scanRepo as scanUnreferencedAdminRoutes } from "../architecture/unreferencedAdminRoutesRatchet";
import { inspectClientChunks } from "../ci/check-client-bundle-budget.mjs";
import { partitionTestFiles } from "../ci/testIsolation";
import { computeTypecheckPartition } from "../ci/typecheckPartition.mjs";

const MIB = 1024 * 1024;
const KIB = 1024;

export interface ProcStatsBudgets {
  note: string;
  targets: Record<string, number>;
  ceilings: {
    apiRoutes: number;
    pages: number;
    largeStaticJsonImports: number;
    circularImports: number;
    useClientFiles: number;
    eagerClientSourceBytes: number;
    publicAssetsBytes: number;
  };
}

export interface ProcStatsReport {
  generatedAt: string;
  surface: {
    apiRoutes: number;
    pages: number;
    largeStaticJsonImports: number;
    circularImports: number;
    unreferencedAdminRoutes: number;
    useClientFiles: number;
    knipBaselineFiles: number;
    knipBaselineDependencies: number;
    duplicateClustersBaseline: number;
    turnMongoLoopsBaseline: number;
    turnMongoLoopsLive: number | null;
  };
  clientEager: {
    moduleCount: number;
    clientModuleCount: number;
    sourceBytes: number;
    clientSourceBytes: number;
    dynamicOnlyCount: number;
    topModules: Array<{ file: string; bytes: number; client: boolean }>;
  };
  clientChunks: {
    available: boolean;
    chunkCount: number;
    totalBytes: number;
    maxChunkBytes: number;
    topChunks: Array<{ name: string; bytes: number }>;
  };
  publicAssets: {
    totalBytes: number;
    fileCount: number;
    byTopDir: Array<{ name: string; bytes: number }>;
    largestFiles: Array<{ path: string; bytes: number }>;
  };
  buildAndTest: {
    typecheckLibFiles: number;
    typecheckAppFiles: number;
    typecheckTestFiles: number;
    vitestFastFiles: number;
    vitestIsolatedFiles: number;
    durationWeightsEntries: number;
  };
  liveProbe?: {
    baseUrl: string;
    healthStatus: number | null;
    readyStatus: number | null;
    adminProcStatsStatus: number | null;
    rssMb: number | null;
    heapUsedMb: number | null;
    budgetStatus: string | null;
  };
}

const SKIP_TEST_SUFFIXES = [".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx", ".d.ts"];

function isProductionTsFile(name: string): boolean {
  if (!name.endsWith(".ts") && !name.endsWith(".tsx")) return false;
  return !SKIP_TEST_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

export function hasUseClientDirective(source: string): boolean {
  const head = source.slice(0, 240).trimStart();
  return head.startsWith('"use client"') || head.startsWith("'use client'");
}

function countUseClientFiles(root: string): number {
  const srcRoot = path.join(root, "src");
  let count = 0;

  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "__tests__" || entry.name === "__mocks__") continue;
        walk(full);
      } else if (entry.isFile() && isProductionTsFile(entry.name)) {
        if (hasUseClientDirective(readFileSync(full, "utf8"))) count++;
      }
    }
  }

  walk(srcRoot);
  return count;
}

export function measurePublicAssets(root: string): ProcStatsReport["publicAssets"] {
  const publicRoot = path.join(root, "public");
  const byDir = new Map<string, number>();
  const files: Array<{ path: string; bytes: number }> = [];
  let totalBytes = 0;

  function walk(dir: string, topName: string | null): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const bucket = topName ?? entry.name;
      if (entry.isDirectory()) {
        walk(full, bucket);
      } else if (entry.isFile()) {
        const size = statSync(full).size;
        totalBytes += size;
        byDir.set(bucket, (byDir.get(bucket) ?? 0) + size);
        files.push({
          path: path.relative(publicRoot, full).split(path.sep).join("/"),
          bytes: size,
        });
      }
    }
  }

  walk(publicRoot, null);
  return {
    totalBytes,
    fileCount: files.length,
    byTopDir: [...byDir.entries()]
      .map(([name, bytes]) => ({ name, bytes }))
      .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
      .slice(0, 12),
    largestFiles: files.sort((a, b) => b.bytes - a.bytes).slice(0, 10),
  };
}

function measureClientEager(root: string): ProcStatsReport["clientEager"] {
  const tempDir = mkdtempSync(path.join(tmpdir(), "ahd-procstats-"));
  const outJson = path.join(tempDir, "client-graph.json");
  try {
    execFileSync(
      process.execPath,
      [path.join(root, "scripts/perf/page-load/client-graph.mjs"), `--json=${outJson}`],
      { cwd: root, stdio: ["ignore", "pipe", "pipe"] }
    );
    const parsed = JSON.parse(readFileSync(outJson, "utf8")) as {
      totalBytes: number;
      clientBytes: number;
      modules: Array<{ file: string; bytes: number; client: boolean }>;
      dynamicOnly: string[];
    };
    return {
      moduleCount: parsed.modules.length,
      clientModuleCount: parsed.modules.filter((m) => m.client).length,
      sourceBytes: parsed.totalBytes,
      clientSourceBytes: parsed.clientBytes,
      dynamicOnlyCount: parsed.dynamicOnly.length,
      topModules: parsed.modules.slice(0, 10).map(({ file, bytes, client }) => ({
        file,
        bytes,
        client,
      })),
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function measureClientChunks(root: string): ProcStatsReport["clientChunks"] {
  const chunksDir = path.join(root, ".next/static/chunks");
  try {
    const inspected = inspectClientChunks(chunksDir);
    return {
      available: true,
      chunkCount: inspected.chunks.length,
      totalBytes: inspected.totalBytes,
      maxChunkBytes: inspected.chunks[0]?.bytes ?? 0,
      topChunks: inspected.chunks.slice(0, 5),
    };
  } catch {
    return {
      available: false,
      chunkCount: 0,
      totalBytes: 0,
      maxChunkBytes: 0,
      topChunks: [],
    };
  }
}

export function findCeilingViolations(
  report: Pick<ProcStatsReport, "surface" | "clientEager" | "publicAssets">,
  budgets: ProcStatsBudgets["ceilings"]
): string[] {
  const checks: Array<[string, number, number]> = [
    ["apiRoutes", report.surface.apiRoutes, budgets.apiRoutes],
    ["pages", report.surface.pages, budgets.pages],
    [
      "largeStaticJsonImports",
      report.surface.largeStaticJsonImports,
      budgets.largeStaticJsonImports,
    ],
    ["circularImports", report.surface.circularImports, budgets.circularImports],
    ["useClientFiles", report.surface.useClientFiles, budgets.useClientFiles],
    ["eagerClientSourceBytes", report.clientEager.sourceBytes, budgets.eagerClientSourceBytes],
    ["publicAssetsBytes", report.publicAssets.totalBytes, budgets.publicAssetsBytes],
  ];
  return checks
    .filter(([, actual, limit]) => actual > limit)
    .map(([name, actual, limit]) => `${name}: ${actual} > ceiling ${limit}`);
}

async function probeLiveServer(baseUrl: string): Promise<ProcStatsReport["liveProbe"]> {
  const normalized = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const probe: NonNullable<ProcStatsReport["liveProbe"]> = {
    baseUrl: normalized,
    healthStatus: null,
    readyStatus: null,
    adminProcStatsStatus: null,
    rssMb: null,
    heapUsedMb: null,
    budgetStatus: null,
  };

  try {
    const res = await fetch(`${normalized}/api/health`);
    probe.healthStatus = res.status;
  } catch {
    probe.healthStatus = null;
  }

  try {
    const res = await fetch(`${normalized}/api/health/ready`);
    probe.readyStatus = res.status;
  } catch {
    probe.readyStatus = null;
  }

  const cookie = process.env.AHD_ADMIN_COOKIE?.trim();
  if (cookie) {
    try {
      const res = await fetch(`${normalized}/api/admin/health/procstats`, {
        headers: { cookie },
      });
      probe.adminProcStatsStatus = res.status;
      if (res.ok) {
        const body = (await res.json()) as {
          memory?: { rssMb?: number; heapUsedMb?: number };
          budget?: { status?: string };
        };
        probe.rssMb = body.memory?.rssMb ?? null;
        probe.heapUsedMb = body.memory?.heapUsedMb ?? null;
        probe.budgetStatus = body.budget?.status ?? null;
      }
    } catch {
      probe.adminProcStatsStatus = null;
    }
  }

  return probe;
}

export async function collectRepoProcStats(
  root = process.cwd(),
  options: { includeLoops?: boolean; liveUrl?: string } = {}
): Promise<ProcStatsReport> {
  const surface = scanBuildSurface(root);
  const circularImports = scanCircularImports(root);
  const unreferencedAdminRoutes = scanUnreferencedAdminRoutes(root);

  const knipBaseline = JSON.parse(
    readFileSync(path.join(root, "scripts/architecture/knipRatchet.baseline.json"), "utf8")
  ) as { files: string[]; dependencyCount: number };
  const duplicateBaseline = JSON.parse(
    readFileSync(path.join(root, "scripts/architecture/duplicateCodeRatchet.baseline.json"), "utf8")
  ) as { clusters: unknown[] };
  const loopsBaseline = JSON.parse(
    readFileSync(path.join(root, "scripts/architecture/turnMongoLoops.baseline.json"), "utf8")
  ) as { findings: Record<string, number> };
  const weightsJson = JSON.parse(
    readFileSync(path.join(root, "scripts/ci/test-duration-weights.json"), "utf8")
  ) as Record<string, number>;

  const tcPartition = computeTypecheckPartition(root);
  const testPartition = partitionTestFiles(root);

  const report: ProcStatsReport = {
    generatedAt: new Date().toISOString(),
    surface: {
      apiRoutes: surface.apiRoutes,
      pages: surface.pages,
      largeStaticJsonImports: surface.largeStaticJsonImports,
      circularImports: circularImports.length,
      unreferencedAdminRoutes: unreferencedAdminRoutes.length,
      useClientFiles: countUseClientFiles(root),
      knipBaselineFiles: knipBaseline.files.length,
      knipBaselineDependencies: knipBaseline.dependencyCount,
      duplicateClustersBaseline: duplicateBaseline.clusters.length,
      turnMongoLoopsBaseline: Object.values(loopsBaseline.findings ?? {}).reduce(
        (sum, val) => sum + val,
        0
      ),
      turnMongoLoopsLive: options.includeLoops ? findTurnMongoLoops(root).length : null,
    },
    clientEager: measureClientEager(root),
    clientChunks: measureClientChunks(root),
    publicAssets: measurePublicAssets(root),
    buildAndTest: {
      typecheckLibFiles: tcPartition.libFiles.length,
      typecheckAppFiles: tcPartition.appFiles.length,
      typecheckTestFiles: tcPartition.testFiles.length,
      vitestFastFiles: testPartition.fast.length,
      vitestIsolatedFiles: testPartition.isolated.length,
      durationWeightsEntries: Object.keys(weightsJson).length,
    },
  };

  if (options.liveUrl) {
    report.liveProbe = await probeLiveServer(options.liveUrl);
  }

  return report;
}

function fmtMb(bytes: number): string {
  return `${(bytes / MIB).toFixed(2)} MiB`;
}

function fmtKb(bytes: number): string {
  return `${(bytes / KIB).toFixed(1)} KiB`;
}

function printReport(report: ProcStatsReport): void {
  console.log("AHD Project Svelte ProcStats");
  console.log("=".repeat(60));
  console.log(`Generated: ${report.generatedAt}`);
  console.log();
  console.log("Codebase Surface:");
  console.log(`  API routes:               ${report.surface.apiRoutes}`);
  console.log(`  Pages:                    ${report.surface.pages}`);
  console.log(`  Large static JSON (>100K): ${report.surface.largeStaticJsonImports}`);
  console.log(`  Circular import cycles:   ${report.surface.circularImports}`);
  console.log(`  Unreferenced admin routes: ${report.surface.unreferencedAdminRoutes}`);
  console.log(`  "use client" files:       ${report.surface.useClientFiles}`);
  console.log(
    `  Knip baseline:            ${report.surface.knipBaselineFiles} files, ${report.surface.knipBaselineDependencies} deps`
  );
  console.log(`  Duplicate clusters (base): ${report.surface.duplicateClustersBaseline}`);
  console.log(
    `  Turn Mongo loops:         ${report.surface.turnMongoLoopsLive ?? "skipped"} live (baseline ${report.surface.turnMongoLoopsBaseline})`
  );
  console.log();
  console.log("Root Client Eager Graph:");
  console.log(
    `  Modules: ${report.clientEager.moduleCount} (${report.clientEager.clientModuleCount} client, ${report.clientEager.dynamicOnlyCount} dynamic-only)`
  );
  console.log(
    `  Source:  ${fmtKb(report.clientEager.sourceBytes)} total (${fmtKb(report.clientEager.clientSourceBytes)} client)`
  );
  for (const mod of report.clientEager.topModules.slice(0, 5)) {
    console.log(`    - ${fmtKb(mod.bytes).padStart(9)}  ${mod.file}`);
  }
  console.log();
  console.log("Built Client Chunks:");
  if (report.clientChunks.available) {
    console.log(
      `  ${report.clientChunks.chunkCount} chunks, total ${fmtMb(report.clientChunks.totalBytes)}, max ${fmtKb(report.clientChunks.maxChunkBytes)}`
    );
  } else {
    console.log("  (unavailable: run next build first)");
  }
  console.log();
  console.log("Public Assets:");
  console.log(
    `  Total: ${fmtMb(report.publicAssets.totalBytes)} across ${report.publicAssets.fileCount} files`
  );
  for (const dir of report.publicAssets.byTopDir.slice(0, 6)) {
    console.log(`    - ${fmtMb(dir.bytes).padStart(10)}  public/${dir.name}`);
  }
  console.log();
  console.log("Typecheck & Vitest Partition:");
  console.log(
    `  Typecheck: ${report.buildAndTest.typecheckLibFiles} lib, ${report.buildAndTest.typecheckAppFiles} app, ${report.buildAndTest.typecheckTestFiles} test files`
  );
  console.log(
    `  Vitest:    ${report.buildAndTest.vitestFastFiles} fast, ${report.buildAndTest.vitestIsolatedFiles} isolated (${report.buildAndTest.durationWeightsEntries} duration weights)`
  );
  if (report.liveProbe) {
    console.log();
    console.log("Live Server Probe:");
    console.log(
      `  ${report.liveProbe.baseUrl}: health=${report.liveProbe.healthStatus}, ready=${report.liveProbe.readyStatus}, rss=${report.liveProbe.rssMb ?? "n/a"} MiB, heap=${report.liveProbe.heapUsedMb ?? "n/a"} MiB, budget=${report.liveProbe.budgetStatus ?? "n/a"}`
    );
  }
}

function flagValue(flag: string): string | undefined {
  const prefix = `${flag}=`;
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

async function main(): Promise<void> {
  const includeLoops = !process.argv.includes("--no-loops");
  const check = process.argv.includes("--check");
  const jsonOut = flagValue("--json");
  const liveUrl = flagValue("--live");

  const report = await collectRepoProcStats(process.cwd(), { includeLoops, liveUrl });
  printReport(report);

  if (jsonOut) {
    writeFileSync(jsonOut, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(`\nWrote ${jsonOut}`);
  }

  if (check) {
    const budgets = JSON.parse(
      readFileSync(path.join(process.cwd(), "scripts/architecture/procstatsBudgets.json"), "utf8")
    ) as ProcStatsBudgets;
    const violations = findCeilingViolations(report, budgets.ceilings);
    if (violations.length > 0) {
      console.error("\nProcStats ceiling violations:");
      for (const item of violations) console.error(`  - ${item}`);
      process.exitCode = 1;
    } else {
      console.log("\nProcStats ceilings passed.");
    }
  }
}

const isEntry =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntry) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
