import { describe, expect, it, vi, beforeEach } from "vitest";

const { sendMock, destroy } = vi.hoisted(() => ({
  sendMock: vi.fn().mockResolvedValue({}),
  destroy: vi.fn(),
}));

vi.mock("@aws-sdk/client-s3", () => {
  class PutObjectCommand {
    input: Record<string, unknown>;
    constructor(input: Record<string, unknown>) {
      this.input = input;
    }
  }
  class HeadObjectCommand extends PutObjectCommand {}
  class DeleteObjectCommand {
    input: Record<string, unknown>;
    constructor(input: Record<string, unknown>) {
      this.input = input;
    }
  }
  class ListObjectsV2Command {
    input: Record<string, unknown>;
    constructor(input: Record<string, unknown>) {
      this.input = input;
    }
  }
  class S3Client {
    send = sendMock;
    destroy = destroy;
  }
  return {
    S3Client,
    PutObjectCommand,
    HeadObjectCommand,
    DeleteObjectCommand,
    ListObjectsV2Command,
  };
});

import { afterEach } from "vitest";
import { HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { uploadFile, extToContentType, uploadVerifiedArchive } from "./r2";

describe("r2 uploadFile content-type", () => {
  beforeEach(() => {
    sendMock.mockClear();
  });

  function lastPutInput(): Record<string, unknown> {
    const call = sendMock.mock.calls.at(-1);
    return (call?.[0] as { input: Record<string, unknown> }).input;
  }

  it("derives the content-type from the key extension when none is provided", async () => {
    await uploadFile("party-logos/us-4-123.webp", Buffer.from("x"));
    expect(lastPutInput().ContentType).toBe("image/webp");
  });

  it("normalizes uppercase extensions", async () => {
    await uploadFile("avatars/abc-1.PNG", Buffer.from("x"));
    expect(lastPutInput().ContentType).toBe("image/png");
  });

  it("respects an explicitly provided content-type", async () => {
    await uploadFile("charts/seats.png", Buffer.from("x"), "image/svg+xml");
    expect(lastPutInput().ContentType).toBe("image/svg+xml");
  });

  it("leaves content-type undefined for unknown extensions", async () => {
    await uploadFile("misc/data.bin", Buffer.from("x"));
    expect(lastPutInput().ContentType).toBeUndefined();
  });
});

describe("extToContentType", () => {
  it("maps common image extensions", () => {
    expect(extToContentType("webp")).toBe("image/webp");
    expect(extToContentType("JPG")).toBe("image/jpeg");
    expect(extToContentType("unknown")).toBeUndefined();
  });
});

describe("retention archive upload", () => {
  beforeEach(() => {
    sendMock.mockReset();
    destroy.mockClear();
    vi.stubEnv("CLOUDFLARE_R2_ACCOUNT_ID", "test-account");
    vi.stubEnv("CLOUDFLARE_R2_RETENTION_BUCKET_NAME", "private-archives");
    vi.stubEnv("CLOUDFLARE_R2_RETENTION_ACCESS_KEY_ID", "private-key");
    vi.stubEnv("CLOUDFLARE_R2_RETENTION_SECRET_ACCESS_KEY", "synthetic");
    vi.stubEnv("CLOUDFLARE_R2_ACCESS_KEY_ID", "media-key");
    vi.stubEnv("CLOUDFLARE_R2_BUCKET_NAME", "public-media");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    sendMock.mockReset().mockResolvedValue({});
  });

  const body = Buffer.from("synthetic archive");
  const key = "retention/test/part";
  const etag = '"sentinel"';

  it("verifies the ETag and byte length of the exact R2 object", async () => {
    sendMock.mockResolvedValueOnce({ ETag: etag }).mockResolvedValueOnce({
      ETag: etag,
      ContentLength: body.length,
    });
    await expect(uploadVerifiedArchive(key, body)).resolves.toBeUndefined();
    expect(sendMock.mock.calls[0][0]).toBeInstanceOf(PutObjectCommand);
    expect(sendMock.mock.calls[0][0].input).toMatchObject({
      Key: key,
      Bucket: "private-archives",
      Body: body,
      ContentLength: body.length,
    });
    expect(sendMock.mock.calls[1][0]).toBeInstanceOf(HeadObjectCommand);
    expect(sendMock.mock.calls[1][0].input.Key).toBe(key);
    expect(destroy).toHaveBeenCalledOnce();
  });

  it.each([
    [undefined, etag, body.length],
    [etag, undefined, body.length],
    [etag, '"other"', body.length],
    [etag, etag, body.length - 1],
  ])("rejects mismatched R2 metadata (%s, %s, %s)", async (putETag, storedETag, length) => {
    sendMock.mockResolvedValueOnce({ ETag: putETag }).mockResolvedValueOnce({
      ETag: storedETag,
      ContentLength: length,
    });
    await expect(uploadVerifiedArchive(key, body)).rejects.toThrow(
      "R2 archive verification failed"
    );
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("does not verify a rejected upload", async () => {
    sendMock.mockRejectedValueOnce(new Error("PUT rejected"));
    await expect(uploadVerifiedArchive(key, body)).rejects.toThrow("PUT rejected");
    expect(sendMock).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("never uses the public upload bucket for retention archives", async () => {
    vi.stubEnv("CLOUDFLARE_R2_RETENTION_BUCKET_NAME", "public-media");
    await expect(uploadVerifiedArchive(key, body)).rejects.toThrow("private R2 retention bucket");
    expect(sendMock).not.toHaveBeenCalled();
  });
});
