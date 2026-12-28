/**
 * Password reset tokens.
 *
 * A reset token is minted on POST /api/auth/forgot-password and burned on
 * POST /api/auth/reset-password. Only the sha256 of the raw token is stored
 * (same posture as botApiKeys), so a database read never yields a usable
 * link. Tokens are single use and expire after 30 minutes; expiry is
 * enforced by query filter, not by TTL index, so no index bootstrap is
 * required for correctness.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "crypto";
import { ObjectId } from "mongodb";
import { authConfig } from "@/lib/config/auth";
import { getDb } from "@/lib/mongodb";
import { passwordResetsCollection } from "@/lib/db/repositories/passwordResets";

export const PASSWORD_RESETS_COLLECTION = "passwordResets";
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
const TOKEN_PREFIX = "ahdr_";
const RESET_DELIVERY_KEY_DOMAIN = "ahd-password-reset-delivery-key-v1";
const RESET_DELIVERY_ENVELOPE_VERSION = "v1";

export interface PasswordResetDiscordDelivery {
  discordId: string;
  /** AES-256-GCM sealed reset URL (preferred; cleared on delivery). */
  encryptedUrl?: string;
  /** @deprecated Legacy plaintext field retained only for 30-min rollout reads. */
  url?: string;
  queuedAt: Date;
  deliveredAt: Date | null;
}

function resetDeliveryKey(): Buffer {
  const secret = authConfig.authSecret();
  if (!secret) throw new Error("passwordReset: AUTH_SECRET is not configured");
  return createHmac("sha256", secret).update(RESET_DELIVERY_KEY_DOMAIN).digest();
}

export function sealPasswordResetDeliveryUrl(url: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", resetDeliveryKey(), iv, { authTagLength: 16 });
  const ciphertext = Buffer.concat([cipher.update(url, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [RESET_DELIVERY_ENVELOPE_VERSION, iv, ciphertext, tag]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

export function openPasswordResetDeliveryUrl(sealed: string | null | undefined): string | null {
  if (typeof sealed !== "string" || sealed.length === 0 || sealed.length > 4096) return null;
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== RESET_DELIVERY_ENVELOPE_VERSION) return null;
  try {
    const [, iv, ciphertext, tag] = parts.map((part) => Buffer.from(part, "base64url"));
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = createDecipheriv("aes-256-gcm", resetDeliveryKey(), iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export interface PasswordResetDoc {
  _id: ObjectId;
  userId: ObjectId;
  tokenHash: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
  /** Set when the account has a linked Discord and the bot should DM the link. */
  discordDelivery: PasswordResetDiscordDelivery | null;
}

function hashResetToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

/**
 * Mint a new reset token for a user. Any prior unused tokens for the same
 * user are invalidated first, so only the newest link works.
 */
export async function createPasswordReset(
  userId: ObjectId
): Promise<{ rawToken: string; doc: PasswordResetDoc }> {
  const rawToken = `${TOKEN_PREFIX}${randomBytes(24).toString("base64url")}`;
  const now = new Date();
  const db = await getDb();
  const collection = passwordResetsCollection<PasswordResetDoc>(db);

  await collection.updateMany({ userId, usedAt: null }, { $set: { usedAt: now } });

  const doc: PasswordResetDoc = {
    _id: new ObjectId(),
    userId,
    tokenHash: hashResetToken(rawToken),
    createdAt: now,
    expiresAt: new Date(now.getTime() + PASSWORD_RESET_TTL_MS),
    usedAt: null,
    discordDelivery: null,
  };
  await collection.insertOne(doc);
  return { rawToken, doc };
}

/**
 * Atomically consume a reset token: marks it used only when it matches,
 * is unused, and is unexpired. Returns the pre-update doc on success so the
 * caller gets the userId, or null on any invalid/expired/used token.
 */
export async function consumePasswordReset(rawToken: string): Promise<PasswordResetDoc | null> {
  if (!rawToken.startsWith(TOKEN_PREFIX)) return null;
  const db = await getDb();
  return passwordResetsCollection<PasswordResetDoc>(db).findOneAndUpdate(
    { tokenHash: hashResetToken(rawToken), usedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { usedAt: new Date() } }
  );
}
