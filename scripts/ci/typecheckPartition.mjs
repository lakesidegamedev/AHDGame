import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const APP_SEED_PREFIXES = [
  "src/app/",
  "src/components/",
  "src/hooks/",
  "src/contexts/",
  "src/landing-islands/",
  "src/lib/test-utils/",
  "src/lib/migrations/",
  ".next/",
];

const APP_SEED_EXACT = new Set([
  "src/proxy.ts",
  "src/instrumentation-client.ts",
  "src/lib/turn/corporation/fundedProducerTurn.ts",
  "src/lib/turn/corporation/producerTurnDemand.ts",
  "instrumentation.ts",
  "next.config.ts",
  "sentry.edge.config.ts",
  "sentry.server.config.ts",
]);

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function isTestFile(rel) {
  if (rel.startsWith("tests/") || rel.startsWith("scripts/")) return true;
  if (!rel.startsWith("src/")) return false;
  if (rel.includes("/__tests__/")) return true;
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(rel);
}

function isAppSeed(rel) {
  if (APP_SEED_EXACT.has(rel)) return true;
  if (APP_SEED_PREFIXES.some((prefix) => rel.startsWith(prefix))) return true;
  if (rel.startsWith("src/") && rel.endsWith(".tsx")) return true;
  return false;
}

function resolveRelativeOrAlias(repoRoot, fromAbs, spec) {
  let base;
  if (spec.startsWith("@/")) {
    base = path.join(repoRoot, "src", spec.slice(2));
  } else if (spec.startsWith("@shared/")) {
    base = path.join(repoRoot, "src/shared", spec.slice(8));
  } else if (spec.startsWith("./") || spec.startsWith("../")) {
    base = path.resolve(path.dirname(fromAbs), spec);
  } else {
    return null;
  }

  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.d.ts`,
    `${base}.mts`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
    path.join(base, "index.d.ts"),
  ];
  for (const cand of candidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      return toPosix(path.relative(repoRoot, cand));
    }
  }
  return null;
}

function loadImportCache(cachePath) {
  if (!cachePath || !fs.existsSync(cachePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function computeTypecheckPartition(repoRoot, options = {}) {
  const { importCachePath } = options;
  const rootConfigPath = path.join(repoRoot, "tsconfig.json");
  const configResult = ts.readConfigFile(rootConfigPath, ts.sys.readFile);
  if (configResult.error) {
    throw new Error(
      ts.formatDiagnostic(configResult.error, {
        getCanonicalFileName: (f) => f,
        getCurrentDirectory: () => repoRoot,
        getNewLine: () => "\n",
      })
    );
  }

  const parsed = ts.parseJsonConfigFileContent(configResult.config, ts.sys, repoRoot);
  const allRelFiles = parsed.fileNames.map((abs) => toPosix(path.relative(repoRoot, abs))).sort();

  const ambientDtsFiles = [];
  const candidateLibSet = new Set();
  const appSeedSet = new Set();
  const testSet = new Set();

  for (const rel of allRelFiles) {
    if (rel.endsWith(".d.ts")) {
      ambientDtsFiles.push(rel);
      continue;
    }
    if (isTestFile(rel)) {
      testSet.add(rel);
      continue;
    }
    if (!rel.startsWith("src/") || isAppSeed(rel)) {
      if (isAppSeed(rel)) {
        appSeedSet.add(rel);
      } else {
        testSet.add(rel);
      }
      continue;
    }
    candidateLibSet.add(rel);
  }

  const prevCache = loadImportCache(importCachePath);
  const nextCache = {};
  let cacheDirty = false;
  const forwardImports = new Map();
  const reverseLibGraph = new Map();

  for (const rel of candidateLibSet) {
    const abs = path.join(repoRoot, rel);
    const stat = fs.statSync(abs);
    const cached = prevCache[rel];
    let resolvedTargets;
    if (
      cached &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size &&
      Array.isArray(cached.targets)
    ) {
      resolvedTargets = cached.targets;
    } else {
      const sourceText = fs.readFileSync(abs, "utf8");
      const info = ts.preProcessFile(sourceText, true, true);
      resolvedTargets = [];
      for (const imp of info.importedFiles) {
        const targetRel = resolveRelativeOrAlias(repoRoot, abs, imp.fileName);
        if (targetRel) {
          resolvedTargets.push(targetRel);
        }
      }
      cacheDirty = true;
    }

    nextCache[rel] = { mtimeMs: stat.mtimeMs, size: stat.size, targets: resolvedTargets };
    forwardImports.set(rel, resolvedTargets);
    for (const targetRel of resolvedTargets) {
      if (candidateLibSet.has(targetRel)) {
        let callers = reverseLibGraph.get(targetRel);
        if (!callers) {
          callers = [];
          reverseLibGraph.set(targetRel, callers);
        }
        callers.push(rel);
      }
    }
  }

  if (
    importCachePath &&
    (cacheDirty || Object.keys(prevCache).length !== Object.keys(nextCache).length)
  ) {
    fs.mkdirSync(path.dirname(importCachePath), { recursive: true });
    fs.writeFileSync(importCachePath, JSON.stringify(nextCache), "utf8");
  }

  const movedToApp = new Set();
  const queue = [];

  for (const rel of candidateLibSet) {
    const targets = forwardImports.get(rel) ?? [];
    for (const targetRel of targets) {
      if (targetRel.endsWith(".json") || targetRel.endsWith(".d.ts")) continue;
      if (!candidateLibSet.has(targetRel)) {
        if (!movedToApp.has(rel)) {
          movedToApp.add(rel);
          queue.push(rel);
        }
        break;
      }
    }
  }

  while (queue.length > 0) {
    const cur = queue.shift();
    for (const caller of reverseLibGraph.get(cur) ?? []) {
      if (!movedToApp.has(caller)) {
        movedToApp.add(caller);
        queue.push(caller);
      }
    }
  }

  const libFiles = [];
  const libJsonSet = new Set();
  const appFilesSet = new Set(appSeedSet);

  for (const rel of candidateLibSet) {
    if (movedToApp.has(rel)) {
      appFilesSet.add(rel);
    } else {
      libFiles.push(rel);
    }
  }

  for (const rel of libFiles) {
    for (const targetRel of forwardImports.get(rel) ?? []) {
      if (targetRel.endsWith(".json")) {
        libJsonSet.add(targetRel);
      }
    }
  }

  libFiles.sort();
  const libJsonFiles = [...libJsonSet].sort();
  const appFiles = [...appFilesSet].sort();
  const testFiles = [...testSet].sort();
  ambientDtsFiles.sort();

  const pureLibUnitTests = [];
  const testsAppFiles = [];
  for (const rel of testFiles) {
    if (
      rel.startsWith("src/lib/") &&
      /\.(?:test|spec)\.ts$/.test(rel) &&
      !rel.includes("/__tests__/")
    ) {
      pureLibUnitTests.push(rel);
    } else {
      testsAppFiles.push(rel);
    }
  }

  const testsLibAFiles = [];
  const testsLibBFiles = [];
  for (let i = 0; i < pureLibUnitTests.length; i += 1) {
    if (i % 2 === 0) {
      testsLibAFiles.push(pureLibUnitTests[i]);
    } else {
      testsLibBFiles.push(pureLibUnitTests[i]);
    }
  }

  const sharedTestHelperFiles = testFiles.filter(
    (rel) => !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(rel)
  );

  return {
    allRelFiles,
    ambientDtsFiles,
    libFiles,
    libJsonFiles,
    appFiles,
    testFiles,
    testsAppFiles,
    testsLibAFiles,
    testsLibBFiles,
    sharedTestHelperFiles,
  };
}

function writeIfChanged(filePath, content) {
  if (fs.existsSync(filePath)) {
    const existing = fs.readFileSync(filePath, "utf8");
    if (existing === content) return false;
  }
  fs.writeFileSync(filePath, content, "utf8");
  return true;
}

export function writeTypecheckConfigs(repoRoot, outDirRel = ".cache/typecheck") {
  const outDirAbs = path.join(repoRoot, outDirRel);
  fs.mkdirSync(outDirAbs, { recursive: true });

  const importCachePath = path.join(outDirAbs, "import-cache.json");
  const partition = computeTypecheckPartition(repoRoot, { importCachePath });
  const relFromOutDir = (rel) => toPosix(path.relative(outDirAbs, path.join(repoRoot, rel)));
  const rootPrefix = toPosix(path.relative(outDirAbs, repoRoot)) || ".";

  const sharedPaths = {
    "@/*": [`${rootPrefix}/src/*`],
    "@shared/*": [`${rootPrefix}/src/shared/*`],
  };

  const libConfig = {
    extends: `${rootPrefix}/tsconfig.json`,
    compilerOptions: {
      allowJs: false,
      composite: true,
      noEmit: false,
      declaration: true,
      emitDeclarationOnly: true,
      declarationMap: false,
      incremental: true,
      rootDir: rootPrefix,
      outDir: "./dts",
      tsBuildInfoFile: "./lib.tsbuildinfo",
      paths: sharedPaths,
    },
    include: [],
    files: [
      ...partition.ambientDtsFiles.map(relFromOutDir),
      ...partition.libFiles.map(relFromOutDir),
      ...partition.libJsonFiles.map(relFromOutDir),
    ],
  };

  const makeTier2Config = (tsBuildInfoFile, files) => ({
    extends: `${rootPrefix}/tsconfig.json`,
    compilerOptions: {
      noEmit: true,
      incremental: true,
      tsBuildInfoFile,
      disableSourceOfProjectReferenceRedirect: true,
      paths: sharedPaths,
    },
    references: [{ path: "./tsconfig.lib.json" }],
    include: [],
    files: [...partition.ambientDtsFiles.map(relFromOutDir), ...files.map(relFromOutDir)],
  });

  const configSpecs = [
    ["tsconfig.lib.json", libConfig],
    ["tsconfig.app.json", makeTier2Config("./app.tsbuildinfo", partition.appFiles)],
    [
      "tsconfig.tests-app.json",
      makeTier2Config("./tests-app.tsbuildinfo", partition.testsAppFiles),
    ],
    [
      "tsconfig.tests-lib-a.json",
      makeTier2Config("./tests-lib-a.tsbuildinfo", partition.testsLibAFiles),
    ],
    [
      "tsconfig.tests-lib-b.json",
      makeTier2Config("./tests-lib-b.tsbuildinfo", partition.testsLibBFiles),
    ],
  ];

  const configPaths = {};
  let configsChanged = 0;
  for (const [filename, config] of configSpecs) {
    const absPath = path.join(outDirAbs, filename);
    configsChanged += Number(writeIfChanged(absPath, `${JSON.stringify(config, null, 2)}\n`));
    configPaths[filename] = absPath;
  }

  return {
    partition,
    configsChanged,
    configPaths,
  };
}
