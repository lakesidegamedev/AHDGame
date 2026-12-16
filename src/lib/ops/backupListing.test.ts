import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { send, alert, readFile, clientOptions } = vi.hoisted(() => ({
  send: vi.fn(),
  alert: vi.fn(),
  readFile: vi.fn(),
  clientOptions: vi.fn(),
}));
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  readFile,
}));
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    constructor(options: unknown) {
      clientOptions(options);
    }
    send = send;
    destroy() {}
  },
  ListObjectsV2Command: class {
    constructor(public input: unknown) {}
  },
}));
vi.mock("@/lib/observability/alertOps", () => ({ alertOps: alert }));
import { checkBackupStatus } from "./backupStatus";

const now = new Date("2026-01-03T12:00:00Z");
const env = {
  NODE_ENV: "production",
  AHD_BACKUP_R2_SESSION_FILE: "/run/backup/session.json",
} as const;
const session = {
  endpoint: "https://example.r2.cloudflarestorage.com",
  bucket: "backup",
  prefix: "prod/",
  accessKeyId: "test",
  secretAccessKey: "test",
  sessionToken: "test",
  expiresAt: now.getTime() + 120_000,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  readFile.mockResolvedValue(JSON.stringify(session));
});
afterEach(() => vi.useRealTimers());

it("reads all pages before checking freshness and size", async () => {
  send.mockResolvedValueOnce({
    IsTruncated: true,
    NextContinuationToken: "next",
    Contents: [{ Key: "prod/a.archive.gz", LastModified: now, Size: 79 }],
  });
  send.mockResolvedValueOnce({
    IsTruncated: false,
    Contents: [
      { Key: "prod/b.archive.gz", LastModified: new Date(now.getTime() - 86_400_000), Size: 100 },
    ],
  });
  await checkBackupStatus(env);

  expect(clientOptions).toHaveBeenCalledWith(
    expect.objectContaining({ credentials: expect.objectContaining({ sessionToken: "test" }) })
  );
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].input).toMatchObject({
    Prefix: "prod/",
    ContinuationToken: "next",
  });
  expect(alert.mock.calls[0][0].message).toBe("backup_size_drop");
});

it("uses the current session on each run", async () => {
  send.mockResolvedValue({});
  await checkBackupStatus(env);
  readFile.mockResolvedValue(JSON.stringify({ ...session, sessionToken: "rotated" }));
  await checkBackupStatus(env);
  expect(clientOptions.mock.calls.map(([options]) => options.credentials.sessionToken)).toEqual([
    "test",
    "rotated",
  ]);
});

it("refuses expired or invalid sessions without contacting storage", async () => {
  readFile.mockResolvedValueOnce(JSON.stringify({ ...session, expiresAt: now.getTime() }));
  readFile.mockResolvedValueOnce("invalid JSON");
  await checkBackupStatus(env);
  await checkBackupStatus(env);
  expect(clientOptions).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledTimes(2);
});

it("does not list outside the provisioned prefix", async () => {
  await checkBackupStatus({ ...env, AHD_BACKUP_R2_PREFIX: "other/" });
  expect(clientOptions).not.toHaveBeenCalled();
  expect(alert.mock.calls[0][0].message).toBe(
    "Backup prefix is outside the configured listing scope"
  );
});
