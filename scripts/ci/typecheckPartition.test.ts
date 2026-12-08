import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { computeTypecheckPartition, writeTypecheckConfigs } from "./typecheckPartition.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../..");

describe("typecheck partition", () => {
  const partition = computeTypecheckPartition(repoRoot);
  let tempOutDir: string | undefined;

  afterAll(() => {
    if (tempOutDir) {
      fs.rmSync(tempOutDir, { recursive: true, force: true });
    }
  });

  it("covers every file in root tsconfig.json with zero omissions", () => {
    const covered = new Set([
      ...partition.ambientDtsFiles,
      ...partition.libFiles,
      ...partition.appFiles,
      ...partition.testsAppFiles,
      ...partition.testsLibAFiles,
      ...partition.testsLibBFiles,
    ]);
    const missing = partition.allRelFiles.filter((file) => !covered.has(file));
    expect(missing).toEqual([]);
  });

  it("keeps non-ambient source files strictly disjoint across all five tiers", () => {
    const buckets = [
      partition.libFiles,
      partition.appFiles,
      partition.testsAppFiles,
      partition.testsLibAFiles,
      partition.testsLibBFiles,
    ];
    const seen = new Set<string>();
    for (const bucket of buckets) {
      for (const file of bucket) {
        expect(seen.has(file)).toBe(false);
        seen.add(file);
      }
    }
    expect(seen.size + partition.ambientDtsFiles.length).toBe(partition.allRelFiles.length);
  });

  it("excludes React TSX and forbidden turn hotspots from the declaration-emitting lib tier", () => {
    expect(partition.libFiles.some((file) => file.endsWith(".tsx"))).toBe(false);
    expect(partition.libFiles).not.toContain("src/lib/turn/corporation/fundedProducerTurn.ts");
    expect(partition.libFiles).not.toContain("src/lib/turn/corporation/producerTurnDemand.ts");
    expect(partition.appFiles).toContain("src/lib/turn/corporation/fundedProducerTurn.ts");
    expect(partition.appFiles).toContain("src/lib/turn/corporation/producerTurnDemand.ts");
  });

  it("writes generated tsconfigs idempotently without rewriting unchanged configs", () => {
    tempOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "ahd-typecheck-partition-"));
    const relOut = path.relative(repoRoot, tempOutDir);

    const first = writeTypecheckConfigs(repoRoot, relOut);
    expect(first.configsChanged).toBe(5);

    const second = writeTypecheckConfigs(repoRoot, relOut);
    expect(second.configsChanged).toBe(0);
  });
});
