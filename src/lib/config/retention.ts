function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const retentionConfig = {
  actionLogRowsPerPass: () =>
    Math.max(
      8,
      Math.min(
        20_000,
        Math.floor(positiveNumber(process.env.ACTION_LOG_RETENTION_ROWS_PER_PASS, 8192))
      )
    ),
  actionLogPruneEnabled: () => process.env.ACTION_LOG_RETENTION_ENABLED !== "0",
  archiveAccessKeyId: () => process.env.CLOUDFLARE_R2_RETENTION_ACCESS_KEY_ID,
  archiveSecretAccessKey: () => process.env.CLOUDFLARE_R2_RETENTION_SECRET_ACCESS_KEY,
  archiveBucket: () => process.env.CLOUDFLARE_R2_RETENTION_BUCKET_NAME?.trim(),
  primarySnapshotDays: () => positiveNumber(process.env.PRIMARY_SNAPSHOT_RETENTION_DAYS, 90),
  collectionCountWarning: () => positiveNumber(process.env.OPS_COLLECTION_COUNT_WARNING, 1_000_000),
  collectionStorageWarningMb: () =>
    positiveNumber(process.env.OPS_COLLECTION_STORAGE_WARNING_MB, 1024),
  mongoFreeDiskWarningMb: () => positiveNumber(process.env.OPS_MONGO_FREE_DISK_WARNING_MB, 10_240),
};
