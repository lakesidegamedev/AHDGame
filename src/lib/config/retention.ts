function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const retentionConfig = {
  archiveBucket: () => process.env.CLOUDFLARE_R2_RETENTION_BUCKET_NAME?.trim(),
  primarySnapshotDays: () => positiveNumber(process.env.PRIMARY_SNAPSHOT_RETENTION_DAYS, 90),
  collectionCountWarning: () => positiveNumber(process.env.OPS_COLLECTION_COUNT_WARNING, 1_000_000),
  collectionStorageWarningMb: () =>
    positiveNumber(process.env.OPS_COLLECTION_STORAGE_WARNING_MB, 1024),
  mongoFreeDiskWarningMb: () => positiveNumber(process.env.OPS_MONGO_FREE_DISK_WARNING_MB, 10_240),
};
