import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { alertOps } from "@/lib/observability/alertOps";
import { logger } from "@/lib/observability/logger";

type Backup = { LastModified?: Date; Size?: number; Key?: string };

export function assessBackups(objects: Backup[], now = Date.now()): string[] {
  const backups = objects
    .filter(
      (item) =>
        item.Key?.endsWith(".archive.gz") && item.LastModified && typeof item.Size === "number"
    )
    .sort((a, b) => b.LastModified!.getTime() - a.LastModified!.getTime());
  const latest = backups[0];
  if (!latest || now - latest.LastModified!.getTime() > 30 * 60 * 60_000)
    return ["backup_missing_or_stale"];
  const latestDay = latest.LastModified!.toISOString().slice(0, 10);
  const previousDay = new Date(Date.parse(`${latestDay}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const previous = backups.find(
    (item) => item.LastModified!.toISOString().slice(0, 10) === previousDay
  );
  return previous && latest.Size! < previous.Size! * 0.8 ? ["backup_size_drop"] : [];
}

export async function checkBackupStatus(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const {
    AHD_BACKUP_R2_ENDPOINT: endpoint,
    AHD_BACKUP_R2_BUCKET: bucket,
    AHD_BACKUP_R2_ACCESS_KEY_ID: accessKeyId,
    AHD_BACKUP_R2_SECRET_ACCESS_KEY: secretAccessKey,
    AHD_BACKUP_R2_PREFIX: prefix,
  } = env;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey || !prefix) {
    logger.error("backup-status", "Backup monitoring is not configured");
    alertOps(new Error("Backup monitoring is not configured"), {
      level: "fatal",
      tags: { component: "backup-status" },
    });
    return;
  }
  const client = new S3Client({
    region: "auto",
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
  });
  try {
    const objects: Backup[] = [];
    let token: string | undefined;
    do {
      const page = await client.send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token })
      );
      objects.push(...(page.Contents ?? []));
      if (page.IsTruncated && !page.NextContinuationToken)
        throw new Error("Incomplete backup listing");
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    for (const reason of assessBackups(objects)) {
      logger.error("backup-status", reason);
      alertOps(new Error(reason), { level: "fatal", tags: { component: "backup-status" } });
    }
    logger.info("backup-status", "Backup listing checked", { count: objects.length });
  } catch (error) {
    logger.error("backup-status", "Backup listing failed", error);
    alertOps(new Error("Backup listing failed"), {
      level: "fatal",
      tags: { component: "backup-status" },
    });
  } finally {
    client.destroy();
  }
}
