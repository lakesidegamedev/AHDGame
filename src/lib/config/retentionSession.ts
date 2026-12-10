import { readFileSync } from "node:fs";
import { z } from "zod";

const sessionSchema = z.object({
  endpoint: z.url(),
  bucket: z.string().min(1),
  prefix: z.string().min(1),
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
  sessionToken: z.string().min(1),
  expiresAt: z.number().int().positive(),
});

export function retentionSessionFileConfigured(): boolean {
  return Boolean(process.env.CLOUDFLARE_R2_RETENTION_SESSION_FILE?.trim());
}

export function loadRetentionSession() {
  const path = process.env.CLOUDFLARE_R2_RETENTION_SESSION_FILE?.trim();
  if (!path) return undefined;
  try {
    const parsed = sessionSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    if (!parsed.success) return undefined;
    const session = parsed.data;
    const endpoint = new URL(session.endpoint);
    if (
      endpoint.protocol !== "https:" ||
      !endpoint.hostname.endsWith(".r2.cloudflarestorage.com") ||
      endpoint.username ||
      endpoint.password ||
      !session.prefix.startsWith("retention/") ||
      !session.prefix.endsWith("/") ||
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
