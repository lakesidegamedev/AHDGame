import { describe, expect, it } from "vitest";
import { assessBackups } from "./backupStatus";

const now = Date.parse("2026-01-03T12:00:00Z");
const backup = (date: string, size: number) => ({
  Key: "backup.archive.gz",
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
  it("compares the newest backup with the previous day's newest", () => {
    const prior = backup("2026-01-02T12:00:00Z", 100);
    expect(assessBackups([prior, backup("2026-01-03T10:00:00Z", 79)], now)).toEqual([
      "backup_size_drop",
    ]);
    expect(assessBackups([prior, backup("2026-01-03T10:00:00Z", 80)], now)).toEqual([]);
  });
  it("ignores checksum sidecars", () => {
    expect(
      assessBackups(
        [{ Key: "backup.archive.gz.sha256", LastModified: new Date(now), Size: 10 }],
        now
      )
    ).toEqual(["backup_missing_or_stale"]);
  });
});
