import { expect, it, vi } from "vitest";
const { send, alert } = vi.hoisted(() => ({ send: vi.fn(), alert: vi.fn() }));
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send = send;
    destroy() {}
  },
  ListObjectsV2Command: class {
    constructor(public input: unknown) {}
  },
}));
vi.mock("@/lib/observability/alertOps", () => ({ alertOps: alert }));
import { checkBackupStatus } from "./backupStatus";

it("reads all pages before checking freshness and size", async () => {
  vi.useFakeTimers();
  const now = new Date("2026-01-03T12:00:00Z");
  vi.setSystemTime(now);
  const prior = new Date(now.getTime() - 24 * 60 * 60_000);
  send.mockResolvedValueOnce({
    IsTruncated: true,
    NextContinuationToken: "next",
    Contents: [{ Key: "a.archive.gz", LastModified: now, Size: 79 }],
  });
  send.mockResolvedValueOnce({
    IsTruncated: false,
    Contents: [{ Key: "b.archive.gz", LastModified: prior, Size: 100 }],
  });
  await checkBackupStatus({
    AHD_BACKUP_R2_ENDPOINT: "https://example.test",
    AHD_BACKUP_R2_BUCKET: "backup",
    AHD_BACKUP_R2_PREFIX: "test/",
    AHD_BACKUP_R2_ACCESS_KEY_ID: "test",
    AHD_BACKUP_R2_SECRET_ACCESS_KEY: "test",
  });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].input.ContinuationToken).toBe("next");
  expect(alert.mock.calls[0][0].message).toBe("backup_size_drop");
  vi.useRealTimers();
});
