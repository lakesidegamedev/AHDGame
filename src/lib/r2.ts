/**
 * Cloudflare R2 storage client (S3-compatible API).
 *
 * Replaces Vercel Blob for image uploads. Falls back to local disk when
 * R2 credentials are absent (same behavior as the old BLOB_READ_WRITE_TOKEN check).
 */
import {
  S3Client,
  PutObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { retentionConfig } from "@/lib/config/retention";
import { servicesConfig } from "@/lib/config/services";

function hasCredentials(): boolean {
  return Boolean(
    servicesConfig.r2AccountId() &&
    servicesConfig.r2AccessKeyId() &&
    servicesConfig.r2SecretAccessKey()
  );
}

export function isR2Enabled(): boolean {
  return hasCredentials() && Boolean(servicesConfig.r2BucketName());
}

function getArchiveBucket(): string | undefined {
  const bucket = retentionConfig.archiveBucket();
  return bucket && bucket !== servicesConfig.r2BucketName()?.trim() ? bucket : undefined;
}

export function isR2ArchiveEnabled(): boolean {
  return hasCredentials() && Boolean(getArchiveBucket());
}

function getClient(): S3Client {
  return new S3Client({
    region: "auto",
    endpoint: `https://${servicesConfig.r2AccountId()}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: servicesConfig.r2AccessKeyId()!,
      secretAccessKey: servicesConfig.r2SecretAccessKey()!,
    },
  });
}

function getBucket(): string {
  return servicesConfig.r2BucketName()!;
}

function getPublicUrl(key: string): string {
  const base = servicesConfig.r2PublicBaseUrl() ?? "";
  return `${base}/${key}`;
}

/** Upload a buffer to R2 and return the public URL. */
export async function uploadFile(
  key: string,
  buffer: Buffer,
  contentType?: string
): Promise<string> {
  const client = getClient();
  // Without an explicit ContentType, R2 stores the object as
  // application/octet-stream, which breaks image content-type validation and
  // some clients. Derive it from the key's extension as a sensible default.
  const resolvedContentType = contentType ?? extToContentType(getExtFromKey(key));
  await client.send(
    new PutObjectCommand({
      Bucket: getBucket(),
      Key: key,
      Body: buffer,
      ContentType: resolvedContentType,
    })
  );
  return getPublicUrl(key);
}

/** Confirm the stored single-part archive matches its acknowledged upload. */
export async function uploadVerifiedArchive(key: string, buffer: Buffer): Promise<void> {
  const Bucket = getArchiveBucket();
  if (!Bucket) throw new Error("A dedicated private R2 retention bucket is required");
  const client = getClient();
  try {
    const uploaded = await client.send(
      new PutObjectCommand({
        Bucket,
        Key: key,
        Body: buffer,
        ContentType: "application/gzip",
        ContentLength: buffer.length,
      })
    );
    const stored = await client.send(new HeadObjectCommand({ Bucket, Key: key }));
    if (!uploaded.ETag || stored.ETag !== uploaded.ETag || stored.ContentLength !== buffer.length) {
      throw new Error(`R2 archive verification failed for ${key}`);
    }
  } finally {
    client.destroy();
  }
}

/** Delete every object whose key starts with `prefix`. */
export async function deleteByPrefix(prefix: string): Promise<void> {
  const client = getClient();
  const { Contents } = await client.send(
    new ListObjectsV2Command({
      Bucket: getBucket(),
      Prefix: prefix,
    })
  );
  if (Contents && Contents.length > 0) {
    await Promise.all(
      Contents.map((obj) =>
        client.send(new DeleteObjectCommand({ Bucket: getBucket(), Key: obj.Key! })).catch(() => {})
      )
    );
  }
}

const EXT_MIME: Record<string, string> = {
  webp: "image/webp",
  gif: "image/gif",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  svg: "image/svg+xml",
};

export function extToContentType(ext: string): string | undefined {
  return EXT_MIME[ext.toLowerCase()];
}

/** Extract the lowercase file extension from a storage key (no leading dot). */
function getExtFromKey(key: string): string {
  const lastDot = key.lastIndexOf(".");
  if (lastDot < 0 || lastDot === key.length - 1) return "";
  return key.slice(lastDot + 1).toLowerCase();
}

/** Delete a single file by its full public URL. */
export async function deleteFileByUrl(url: string): Promise<void> {
  const client = getClient();
  const base = servicesConfig.r2PublicBaseUrl() ?? "";
  if (!base || !url.startsWith(base)) return;
  const key = url.slice(base.length + 1);
  await client.send(new DeleteObjectCommand({ Bucket: getBucket(), Key: key }));
}
