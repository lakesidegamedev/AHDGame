import { describe, expect, it } from "vitest";
import { assessBackups } from "./backupStatus";

const now = Date.parse("2026-01-03T12:00:00Z");
const backup = (date: string, size: number | undefined, suffix = ".archive.gz") => ({
  Key: `backup${suffix}`,
  LastModified: new Date(date),
  Size: size,
});
describe("backup status", () => {
  it("reports missing and stale backups", () => {
    expect(assessBackups([], now)).toEqual(["backup_missing_or_stale"]);
    expect(assessBackups([backup("2026-01-02T05:00:00Z", 100)], now)).toEqual([
      "backup_missing_or_stale",
    ]);
  });
  it("compares the newest backup with the newest archive from the previous available UTC date", () => {
    const prior = backup("2026-01-02T12:00:00Z", 100);
    expect(assessBackups([prior, backup("2026-01-03T10:00:00Z", 79)], now)).toEqual([
      "backup_size_drop",
    ]);
    expect(assessBackups([prior, backup("2026-01-03T10:00:00Z", 80)], now)).toEqual([]);
  });
  it.each([0, -1, NaN, Infinity, undefined])(
    "reports invalid size %s even for the first archive",
    (size) => {
      expect(assessBackups([backup("2026-01-03T10:00:00Z", size)], now)).toEqual([
        "backup_invalid_size",
      ]);
    }
  );

  it("compares against the newest archive on an earlier UTC date across a missed day", () => {
    const backups = [
      backup("2026-01-03T10:00:00Z", 79),
      backup("2026-01-03T02:00:00Z", 80),
      backup("2026-01-01T22:00:00Z", 100),
      backup("2026-01-01T12:00:00Z", 80),
    ];
    expect(assessBackups(backups, now)).toEqual(["backup_size_drop"]);
  });
  it("ignores checksum sidecars", () => {
    expect(
      assessBackups(
        [{ Key: "backup.archive.gz.sha256", LastModified: new Date(now), Size: 10 }],
        now
      )
    ).toEqual(["backup_missing_or_stale"]);
  });
  it("recognises zstd archives as current backups", () => {
    expect(assessBackups([backup("2026-01-03T10:00:00Z", 100, ".archive.zst")], now)).toEqual([]);
  });
  it("does not read a gzip to zstd change as a size drop", () => {
    const gzip = backup("2026-01-02T12:00:00Z", 100, ".archive.gz");
    const zstd = backup("2026-01-03T10:00:00Z", 79, ".archive.zst");
    expect(assessBackups([gzip, zstd], now)).toEqual([]);
  });
  it("still compares size against the previous archive in the same format", () => {
    const prior = backup("2026-01-02T12:00:00Z", 100, ".archive.zst");
    expect(assessBackups([prior, backup("2026-01-03T10:00:00Z", 79, ".archive.zst")], now)).toEqual(
      ["backup_size_drop"]
    );
  });
});
