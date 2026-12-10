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
  DeleteObjectsCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import {
  loadRetentionSession,
  retentionSessionFileConfigured,
} from "@/lib/config/retentionSession";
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

function archiveTarget() {
  const scoped = retentionSessionFileConfigured();
  const session = scoped ? loadRetentionSession() : undefined;
  if (scoped && !session) return undefined;
  const account = servicesConfig.r2AccountId();
  const bucket = session?.bucket ?? retentionConfig.archiveBucket();
  const accessKeyId = session?.accessKeyId ?? retentionConfig.archiveAccessKeyId();
  const secretAccessKey = session?.secretAccessKey ?? retentionConfig.archiveSecretAccessKey();
  const endpoint =
    session?.endpoint ?? (account ? `https://${account}.r2.cloudflarestorage.com` : undefined);
  if (
    !endpoint ||
    !bucket ||
    bucket === servicesConfig.r2BucketName()?.trim() ||
    !accessKeyId ||
    !secretAccessKey ||
    accessKeyId === servicesConfig.r2AccessKeyId()
  )
    return undefined;
  return {
    endpoint,
    bucket,
    prefix: session?.prefix ?? "",
    credentials: {
      accessKeyId,
      secretAccessKey,
      sessionToken: session?.sessionToken,
    },
  };
}

export function isR2ArchiveEnabled(): boolean {
  return archiveTarget() !== undefined;
}

function requireArchiveTarget() {
  const target = archiveTarget();
  if (!target)
    throw new Error(
      "A dedicated private R2 retention bucket and separate credentials are required"
    );
  return {
    ...target,
    client: new S3Client({
      region: "auto",
      endpoint: target.endpoint,
      credentials: target.credentials,
    }),
  };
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
export async function uploadVerifiedArchive(
  key: string,
  buffer: Buffer,
  contentType = "application/gzip"
): Promise<void> {
  const { bucket: Bucket, prefix, client } = requireArchiveTarget();
  const Key = prefix + key;
  try {
    const uploaded = await client.send(
      new PutObjectCommand({
        Bucket,
        Key,
        Body: buffer,
        ContentType: contentType,
        ContentLength: buffer.length,
      }),
      { abortSignal: AbortSignal.timeout(30_000) }
    );
    const stored = await client.send(new HeadObjectCommand({ Bucket, Key }), {
      abortSignal: AbortSignal.timeout(30_000),
    });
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

export async function deleteRetentionArchiveObjects(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const { bucket: Bucket, prefix, client } = requireArchiveTarget();
  try {
    const result = await client.send(
      new DeleteObjectsCommand({
        Bucket,
        Delete: { Objects: keys.map((key) => ({ Key: prefix + key })) },
      }),
      { abortSignal: AbortSignal.timeout(30_000) }
    );
    if (result.Errors?.length) throw new Error("Private R2 archive cleanup did not complete");
  } finally {
    client.destroy();
  }
}
