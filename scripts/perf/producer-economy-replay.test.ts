import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseFlagValue,
  readReplayRequestText,
  writeReplayRequestFile,
} from "./producer-economy-replay";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "producer-replay-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("producer-economy-replay helpers", () => {
  it("round-trips both plain .json and compressed .json.gz replay fixtures", () => {
    const dir = makeTempDir();
    const payload = {
      turn: 717,
      producers: Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, cash: i * 10 })),
    };

    const plainPath = join(dir, "turn-717.request.json");
    const gzPath = join(dir, "turn-717.request.json.gz");

    const plainSizes = writeReplayRequestFile(plainPath, payload);
    const gzSizes = writeReplayRequestFile(gzPath, payload);

    expect(plainSizes.writtenBytes).toBe(plainSizes.rawBytes);
    expect(gzSizes.writtenBytes).toBeLessThan(gzSizes.rawBytes);
    expect(JSON.parse(readReplayRequestText(plainPath))).toEqual(payload);
    expect(JSON.parse(readReplayRequestText(gzPath))).toEqual(payload);
  });

  it("parses optional CLI flag values cleanly", () => {
    const argv = ["node", "script.ts", "--profile", "/tmp/out.cpuprofile", "--turn", "717"];
    expect(parseFlagValue(argv, "--profile")).toBe("/tmp/out.cpuprofile");
    expect(parseFlagValue(argv, "--turn")).toBe("717");
    expect(parseFlagValue(argv, "--missing")).toBeUndefined();
    expect(parseFlagValue(["node", "script.ts", "--dangling"], "--dangling")).toBeUndefined();
  });
});
