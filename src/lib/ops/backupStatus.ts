import { readFile } from "node:fs/promises";
import { z } from "zod";
import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { serverEnv } from "@/lib/config/read";
import { alertOps } from "@/lib/observability/alertOps";
import { logger } from "@/lib/observability/logger";

type Backup = { LastModified?: Date; Size?: number; Key?: string };

// The backup script uploads zstd archives (.archive.zst); older copies stay gzip.
const ARCHIVE_SUFFIXES = [".archive.gz", ".archive.zst"] as const;

function archiveSuffix(key: string | undefined): string | undefined {
  return ARCHIVE_SUFFIXES.find((suffix) => key?.endsWith(suffix));
}

function validArchiveSize(size: number | undefined): size is number {
  return typeof size === "number" && Number.isSafeInteger(size) && size > 0;
}

export function assessBackups(objects: Backup[], now = Date.now()): string[] {
  const backups = objects
    .filter(
      (item): item is Backup & { LastModified: Date; Key: string } =>
        archiveSuffix(item.Key) !== undefined &&
        item.LastModified !== undefined &&
        Number.isFinite(item.LastModified.getTime())
    )
    .sort((a, b) => b.LastModified.getTime() - a.LastModified.getTime());
  const latest = backups[0];
  if (!latest || now - latest.LastModified.getTime() > 30 * 60 * 60_000)
    return ["backup_missing_or_stale"];
  if (!validArchiveSize(latest.Size)) return ["backup_invalid_size"];

  const latestDay = latest.LastModified.toISOString().slice(0, 10);
  // Compare with the newest valid archive from an earlier UTC date, even after a missed day.
  // Matching the compression format keeps a switch from gzip to zstd from reading as a size drop.
  const suffix = archiveSuffix(latest.Key);
  const previous = backups.find(
    (item): item is Backup & { LastModified: Date; Size: number; Key: string } =>
      archiveSuffix(item.Key) === suffix &&
      item.LastModified.toISOString().slice(0, 10) < latestDay &&
      validArchiveSize(item.Size)
  );
  return previous && latest.Size < previous.Size * 0.8 ? ["backup_size_drop"] : [];
}

const sessionSchema = z.object({
  endpoint: z.url(),
  bucket: z.string().min(1),
  prefix: z.string().min(1),
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
  sessionToken: z.string().min(1),
  expiresAt: z.number().int().positive(),
});

async function readListSession(path: string) {
  try {
    const parsed = sessionSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
    if (!parsed.success) return undefined;
    const session = parsed.data;
    const endpoint = new URL(session.endpoint);
    if (
      endpoint.protocol !== "https:" ||
      !endpoint.hostname.endsWith(".r2.cloudflarestorage.com") ||
      session.expiresAt <= Date.now() + 30_000
    ) {
      return undefined;
    }
    return session;
  } catch {
    // Parsing errors can contain fragments of the credential file.
    return undefined;
  }
}

function reportBackupProblem(message: string): void {
  logger.error("backup-status", message);
  alertOps(new Error(message), { level: "fatal", tags: { component: "backup-status" } });
}

export async function checkBackupStatus(env: NodeJS.ProcessEnv = serverEnv()): Promise<void> {
  const path = env.AHD_BACKUP_R2_SESSION_FILE?.trim();
  if (!path) {
    reportBackupProblem("Backup monitoring is not configured");
    return;
  }
  const session = await readListSession(path);
  if (!session) {
    reportBackupProblem("Backup list credentials are missing, invalid or expiring");
    return;
  }
  const prefix = env.AHD_BACKUP_R2_PREFIX?.trim() || session.prefix;
  if (!prefix.startsWith(session.prefix)) {
    reportBackupProblem("Backup prefix is outside the configured listing scope");
    return;
  }
  const client = new S3Client({
    region: "auto",
    endpoint: session.endpoint,
    credentials: {
      accessKeyId: session.accessKeyId,
      secretAccessKey: session.secretAccessKey,
      sessionToken: session.sessionToken,
    },
  });
  try {
    const objects: Backup[] = [];
    const abortSignal = AbortSignal.timeout(30_000);
    let token: string | undefined;
    do {
      const page = await client.send(
        new ListObjectsV2Command({
          Bucket: session.bucket,
          Prefix: prefix,
          ContinuationToken: token,
        }),
        { abortSignal }
      );
      objects.push(...(page.Contents ?? []));
      if (page.IsTruncated && !page.NextContinuationToken)
        throw new Error("Incomplete backup listing");
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    for (const reason of assessBackups(objects)) {
      reportBackupProblem(reason);
    }
    logger.info("backup-status", "Backup listing checked", { count: objects.length });
  } catch {
    reportBackupProblem("Backup listing failed");
  } finally {
    client.destroy();
  }
}
