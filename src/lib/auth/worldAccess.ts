import { randomBytes } from "node:crypto";
import { ObjectId, type Db, type Document } from "mongodb";
import { authConfig } from "@/lib/config/auth";
import { runtimeConfig } from "@/lib/config/runtime";
import { isHexObjectId } from "@/lib/auth/brokerSso";
import { usersCollection } from "@/lib/db/repositories/users";
import { worldAccessCodesCollection } from "@/lib/db/repositories/worldAccessCodes";
import { worldAccessGrantsCollection } from "@/lib/db/repositories/worldAccessGrants";

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODE_GROUP_LENGTH = 4;

export type WorldAccessCodeKind = "admin" | "invite" | "creator";

export interface WorldAccessCodeDoc {
  _id?: ObjectId;
  code: string;
  kind: WorldAccessCodeKind;
  ownerUserId?: string;
  ownerUsername?: string;
  maxUses: number;
  usesCount: number;
  usedByUserIds: string[];
  grantsInviteQuota: number;
  chainDepth: number;
  note?: string;
  createdBy: string;
  createdAt: Date;
  lastUsedAt?: Date;
  revokedAt: Date | null;
  revokedBy?: string;
  /** The takeover this code paid for. Absent until its one use. */
  creatorSeat?: {
    userId: string;
    characterId: string;
    countryId: string;
    officeLabel: string;
    seats: number;
    claimedAt: Date;
  };
}

export interface WorldAccessGrantDoc extends Document {
  userId?: string;
  username?: string;
  usernameLower?: string;
  role?: "player" | "moderator" | "admin";
  grantsInviteQuota: number;
  note?: string;
  grantedBy: string;
  createdAt: Date;
  claimedAt?: Date;
  claimedUserId?: string;
  revokedAt: Date | null;
  revokedBy?: string;
}

export interface PublicInviteCode {
  code: string;
  shareUrl: string;
  maxUses: number;
  usesCount: number;
  available: boolean;
  revoked: boolean;
  claimedByCount: number;
  chainDepth: number;
}

const indexedDbs = new WeakSet<object>();

/** Build the public redeem URL without regular expressions. */
export function buildAccessShareUrl(code: string): string {
  return shareUrlFor(code);
}

/** Generate a readable single-group segment from the unambiguous alphabet. */
function randomSegment(length: number): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

/** Generate a random `WORLD-XXXX-XXXX` access or invite code. */
export function generateWorldAccessCode(): string {
  return `WORLD-${randomSegment(CODE_GROUP_LENGTH)}-${randomSegment(CODE_GROUP_LENGTH)}`;
}

/** Normalize and validate an access code using character checks only. */
export function normalizeAccessCode(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const upper = raw.trim().toUpperCase();
  if (upper.length < 4 || upper.length > 40) return null;
  for (let i = 0; i < upper.length; i += 1) {
    const c = upper.charCodeAt(i);
    const isUpper = c >= 65 && c <= 90;
    const isDigit = c >= 48 && c <= 57;
    const isDash = c === 45;
    const isUnderscore = c === 95;
    if (!isUpper && !isDigit && !isDash && !isUnderscore) return null;
  }
  return upper;
}

/** True when an account may enter the gated world (or when the gate is off). */
export function isUserAdmittedToWorld(user: {
  role?: string | null;
  isAdmin?: boolean | null;
  worldAccessGrantedAt?: Date | string | null;
}): boolean {
  if (!authConfig.worldAccessGateEnabled()) return true;
  if (user.isAdmin === true || user.role === "admin" || user.role === "moderator") return true;
  return Boolean(user.worldAccessGrantedAt);
}

/** Idempotently create indexes for access codes and pre-login grants. */
export async function ensureWorldAccessIndexes(db: Db): Promise<void> {
  if (indexedDbs.has(db)) return;
  const codes = worldAccessCodesCollection<WorldAccessCodeDoc>(db);
  const grants = worldAccessGrantsCollection<WorldAccessGrantDoc>(db);
  if (typeof codes.createIndex === "function") {
    await codes.createIndex({ code: 1 }, { unique: true });
    await codes.createIndex({ ownerUserId: 1 });
  }
  if (typeof grants.createIndex === "function") {
    await grants.createIndex({ userId: 1 });
    await grants.createIndex({ usernameLower: 1 });
  }
  indexedDbs.add(db);
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

/** Build the public redeem URL without regular expressions. */
function shareUrlFor(code: string): string {
  const rawBase = runtimeConfig.publicBaseUrl() || "https://world.ahousedividedgame.com";
  return `${trimTrailingSlashes(rawBase)}/access?code=${encodeURIComponent(code)}`;
}

function formatPublicInvite(doc: WorldAccessCodeDoc): PublicInviteCode {
  const revoked = doc.revokedAt != null;
  const available = !revoked && doc.usesCount < doc.maxUses;
  return {
    code: doc.code,
    shareUrl: shareUrlFor(doc.code),
    maxUses: doc.maxUses,
    usesCount: doc.usesCount,
    available,
    revoked,
    claimedByCount: Array.isArray(doc.usedByUserIds) ? doc.usedByUserIds.length : doc.usesCount,
    chainDepth: doc.chainDepth ?? 0,
  };
}

/**
 * Ensure an admitted player owns at least `quota` personal single-use invite
 * codes so the invite chain keeps propagating.
 */
export async function ensurePersonalInviteCodes(
  db: Db,
  input: {
    userId: string;
    username: string;
    quota?: number;
    chainDepth?: number;
    createdBy?: string;
  }
): Promise<PublicInviteCode[]> {
  await ensureWorldAccessIndexes(db);
  const codes = worldAccessCodesCollection<WorldAccessCodeDoc>(db);
  const quota = Math.max(0, Math.min(20, Math.floor(input.quota ?? 1)));
  const existing = await codes.find({ kind: "invite", ownerUserId: input.userId }).toArray();
  const missing = Math.max(0, quota - existing.length);

  for (let i = 0; i < missing; i += 1) {
    let inserted = false;
    for (let attempt = 0; attempt < 8 && !inserted; attempt += 1) {
      const code = generateWorldAccessCode();
      try {
        await codes.insertOne({
          code,
          kind: "invite",
          ownerUserId: input.userId,
          ownerUsername: input.username,
          maxUses: 1,
          usesCount: 0,
          usedByUserIds: [],
          grantsInviteQuota: 1,
          chainDepth: input.chainDepth ?? 0,
          createdBy: input.createdBy ?? "system:chain",
          createdAt: new Date(),
          revokedAt: null,
        });
        inserted = true;
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
      }
    }
    if (!inserted) throw new Error("Failed to mint a unique invite code");
  }

  const all = await codes.find({ kind: "invite", ownerUserId: input.userId }).toArray();
  all.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return all.map(formatPublicInvite);
}

/**
 * Apply any pending direct grant for a user (matched by userId or lowercase
 * username) and ensure admitted accounts hold their personal invite code.
 */
export async function applyPendingWorldAccessGrant<T extends Document>(
  db: Db,
  userDoc: T
): Promise<T> {
  if (!authConfig.worldAccessGateEnabled()) return userDoc;
  await ensureWorldAccessIndexes(db);

  const userId = String(userDoc._id);
  const username = typeof userDoc.username === "string" ? userDoc.username : userId;
  const usernameLower = username.toLowerCase();
  const alreadyAdmitted = isUserAdmittedToWorld({
    role: typeof userDoc.role === "string" ? userDoc.role : undefined,
    isAdmin: userDoc.isAdmin === true,
    worldAccessGrantedAt: userDoc.worldAccessGrantedAt as Date | null | undefined,
  });

  if (alreadyAdmitted) {
    if (!userDoc.worldAccessGrantedAt) {
      const now = new Date();
      await usersCollection<Document>(db).updateOne(
        { _id: userDoc._id },
        {
          $set: {
            worldAccessGrantedAt: now,
            worldAccessGrantedBy: "role:staff",
            worldAccessChainDepth: 0,
            updatedAt: now,
          },
        }
      );
      (userDoc as Record<string, unknown>).worldAccessGrantedAt = now;
      (userDoc as Record<string, unknown>).worldAccessGrantedBy = "role:staff";
      (userDoc as Record<string, unknown>).worldAccessChainDepth = 0;
    }
    await ensurePersonalInviteCodes(db, {
      userId,
      username,
      quota: 1,
      chainDepth:
        typeof userDoc.worldAccessChainDepth === "number" ? userDoc.worldAccessChainDepth : 0,
      createdBy: "system:staff",
    });
    return userDoc;
  }

  const grants = worldAccessGrantsCollection<WorldAccessGrantDoc>(db);
  const grant = await grants.findOne({
    revokedAt: null,
    $or: [{ userId }, { usernameLower }],
  });
  if (!grant) return userDoc;

  const now = new Date();
  const updateSet: Record<string, unknown> = {
    worldAccessGrantedAt: now,
    worldAccessGrantedBy: grant.grantedBy,
    worldAccessChainDepth: 0,
    updatedAt: now,
  };
  if (grant.role === "admin") {
    updateSet.isAdmin = true;
    updateSet.role = "admin";
  } else if (grant.role === "moderator" && userDoc.isAdmin !== true && userDoc.role !== "admin") {
    updateSet.role = "moderator";
  }

  await usersCollection<Document>(db).updateOne({ _id: userDoc._id }, { $set: updateSet });
  await grants.updateOne({ _id: grant._id }, { $set: { claimedAt: now, claimedUserId: userId } });
  await ensurePersonalInviteCodes(db, {
    userId,
    username,
    quota: grant.grantsInviteQuota || 1,
    chainDepth: 0,
    createdBy: grant.grantedBy,
  });

  return { ...userDoc, ...updateSet };
}

export type RedeemResult =
  | {
      ok: true;
      alreadyGranted: boolean;
      codeUsed?: string;
      invitedBy?: string | null;
      inviteCodes: PublicInviteCode[];
    }
  | { ok: false; status: 400 | 404 | 409; error: string };

/** Atomically redeem an access or invite code and mint the redeemer's own invite code. */
export async function redeemWorldAccessCode(
  db: Db,
  input: { userId: string; username: string; rawCode: string }
): Promise<RedeemResult> {
  await ensureWorldAccessIndexes(db);
  const code = normalizeAccessCode(input.rawCode);
  if (!code) {
    return { ok: false, status: 400, error: "Enter a valid access or invite code." };
  }

  const users = usersCollection<Document>(db);
  const userOid = new ObjectId(input.userId);
  const userDoc = await users.findOne({ _id: userOid });
  if (!userDoc) {
    return { ok: false, status: 404, error: "Account not found." };
  }

  const alreadyAdmitted = isUserAdmittedToWorld({
    role: typeof userDoc.role === "string" ? userDoc.role : undefined,
    isAdmin: userDoc.isAdmin === true,
    worldAccessGrantedAt: userDoc.worldAccessGrantedAt as Date | null | undefined,
  });
  if (alreadyAdmitted) {
    const inviteCodes = await ensurePersonalInviteCodes(db, {
      userId: input.userId,
      username: input.username,
      quota: 1,
      chainDepth:
        typeof userDoc.worldAccessChainDepth === "number" ? userDoc.worldAccessChainDepth : 0,
    });
    return { ok: true, alreadyGranted: true, inviteCodes };
  }

  const now = new Date();
  const codes = worldAccessCodesCollection<WorldAccessCodeDoc>(db);
  const claimed = await codes.findOneAndUpdate(
    {
      code,
      revokedAt: null,
      ownerUserId: { $ne: input.userId },
      usedByUserIds: { $ne: input.userId },
      $expr: { $lt: ["$usesCount", "$maxUses"] },
    },
    {
      $inc: { usesCount: 1 },
      $push: { usedByUserIds: input.userId },
      $set: { lastUsedAt: now },
    },
    { returnDocument: "after" }
  );

  if (!claimed) {
    const existing = await codes.findOne({ code });
    if (!existing) {
      return { ok: false, status: 404, error: "That access code does not exist." };
    }
    if (existing.revokedAt != null) {
      return { ok: false, status: 409, error: "That access code has been revoked." };
    }
    if (existing.ownerUserId === input.userId) {
      return { ok: false, status: 400, error: "You cannot redeem your own invite code." };
    }
    if (Array.isArray(existing.usedByUserIds) && existing.usedByUserIds.includes(input.userId)) {
      return { ok: false, status: 409, error: "You have already redeemed this code." };
    }
    return { ok: false, status: 409, error: "That access code has already been used up." };
  }

  const nextDepth = (claimed.chainDepth ?? 0) + 1;
  const grantedBy = claimed.ownerUsername ? `invite:${claimed.ownerUsername}` : claimed.createdBy;
  const setFields: Record<string, unknown> = {
    worldAccessGrantedAt: now,
    worldAccessGrantedBy: grantedBy,
    worldAccessCodeUsed: claimed.code,
    worldAccessChainDepth: nextDepth,
    updatedAt: now,
  };
  if (claimed.ownerUserId) {
    setFields.worldAccessInvitedByUserId = claimed.ownerUserId;
  }

  await users.updateOne({ _id: userOid }, { $set: setFields });

  const inviteCodes = await ensurePersonalInviteCodes(db, {
    userId: input.userId,
    username: input.username,
    quota: Math.max(0, claimed.grantsInviteQuota ?? 1),
    chainDepth: nextDepth,
    createdBy: `chain:${claimed.code}`,
  });

  return {
    ok: true,
    alreadyGranted: false,
    codeUsed: claimed.code,
    invitedBy: claimed.ownerUsername ?? null,
    inviteCodes,
  };
}

/** Mint one or more admin-issued access codes. */
export async function mintWorldAccessCodes(
  db: Db,
  input: {
    count?: number;
    maxUses?: number;
    grantsInviteQuota?: number;
    customCode?: string;
    note?: string;
    /** Also lets its one user take over a seat from a computer-run politician. */
    creatorSeat?: boolean;
    actor: string;
  }
): Promise<
  Array<{
    code: string;
    shareUrl: string;
    maxUses: number;
    grantsInviteQuota: number;
    note?: string;
  }>
> {
  await ensureWorldAccessIndexes(db);
  const count = Math.max(1, Math.min(100, Math.floor(input.count ?? 1)));
  const maxUses = input.creatorSeat
    ? 1
    : Math.max(1, Math.min(10000, Math.floor(input.maxUses ?? 1)));
  const grantsInviteQuota = Math.max(0, Math.min(20, Math.floor(input.grantsInviteQuota ?? 1)));

  let normalizedCustom: string | null = null;
  if (input.customCode) {
    if (count !== 1) throw new Error("Custom code can only be used with count = 1");
    normalizedCustom = normalizeAccessCode(input.customCode);
    if (!normalizedCustom)
      throw new Error("Custom code must be 4 to 40 letters, numbers, dashes, or underscores");
  }

  const codes = worldAccessCodesCollection<WorldAccessCodeDoc>(db);
  const created: Array<{
    code: string;
    shareUrl: string;
    maxUses: number;
    grantsInviteQuota: number;
    note?: string;
  }> = [];

  for (let i = 0; i < count; i += 1) {
    let inserted = false;
    for (let attempt = 0; attempt < 8 && !inserted; attempt += 1) {
      const code = normalizedCustom ?? generateWorldAccessCode();
      try {
        await codes.insertOne({
          code,
          kind: input.creatorSeat ? "creator" : "admin",
          maxUses,
          usesCount: 0,
          usedByUserIds: [],
          grantsInviteQuota,
          chainDepth: 0,
          ...(input.note ? { note: input.note.trim().slice(0, 200) } : {}),
          createdBy: input.actor,
          createdAt: new Date(),
          revokedAt: null,
        });
        created.push({
          code,
          shareUrl: shareUrlFor(code),
          maxUses,
          grantsInviteQuota,
          ...(input.note ? { note: input.note.trim().slice(0, 200) } : {}),
        });
        inserted = true;
      } catch (error) {
        if (normalizedCustom && isDuplicateKeyError(error)) {
          throw new Error(`Code ${normalizedCustom} already exists`);
        }
        if (!isDuplicateKeyError(error)) throw error;
      }
    }
    if (!inserted) throw new Error("Failed to generate a unique access code");
  }

  return created;
}

/** Directly grant access by userId and/or username, working pre-login or immediately. */
export async function grantDirectWorldAccess(
  db: Db,
  input: {
    userId?: string;
    username?: string;
    role?: "player" | "moderator" | "admin";
    grantsInviteQuota?: number;
    note?: string;
    actor: string;
  }
): Promise<{
  granted: true;
  appliedImmediately: boolean;
  userId?: string;
  username?: string;
  role?: "player" | "moderator" | "admin";
  inviteCodes: PublicInviteCode[];
}> {
  await ensureWorldAccessIndexes(db);
  const rawUserId = input.userId?.trim();
  const rawUsername = input.username?.trim();
  if (!rawUserId && !rawUsername) {
    throw new Error("Provide a userId or username to grant access.");
  }
  if (rawUserId && !isHexObjectId(rawUserId)) {
    throw new Error("userId must be a 24-character hex string.");
  }

  const userId = rawUserId ? rawUserId.toLowerCase() : undefined;
  const usernameLower = rawUsername ? rawUsername.toLowerCase() : undefined;
  const grantsInviteQuota = Math.max(0, Math.min(20, Math.floor(input.grantsInviteQuota ?? 1)));
  const now = new Date();
  const grants = worldAccessGrantsCollection<WorldAccessGrantDoc>(db);
  const insertResult = await grants.insertOne({
    ...(userId ? { userId } : {}),
    ...(rawUsername ? { username: rawUsername, usernameLower } : {}),
    ...(input.role ? { role: input.role } : {}),
    grantsInviteQuota,
    ...(input.note ? { note: input.note.trim().slice(0, 200) } : {}),
    grantedBy: input.actor,
    createdAt: now,
    revokedAt: null,
  });

  const users = usersCollection<Document>(db);
  const lookup = userId ? { _id: new ObjectId(userId) } : { username: usernameLower };
  const userDoc = await users.findOne(lookup);
  if (!userDoc) {
    return {
      granted: true,
      appliedImmediately: false,
      userId,
      username: rawUsername,
      role: input.role,
      inviteCodes: [],
    };
  }

  const resolvedId = String(userDoc._id);
  const resolvedUsername = typeof userDoc.username === "string" ? userDoc.username : resolvedId;
  const updateSet: Record<string, unknown> = {
    worldAccessGrantedAt: now,
    worldAccessGrantedBy: input.actor,
    worldAccessChainDepth:
      typeof userDoc.worldAccessChainDepth === "number" ? userDoc.worldAccessChainDepth : 0,
    updatedAt: now,
  };
  if (input.role === "admin") {
    updateSet.isAdmin = true;
    updateSet.role = "admin";
  } else if (input.role === "moderator" && userDoc.isAdmin !== true && userDoc.role !== "admin") {
    updateSet.role = "moderator";
  }

  await users.updateOne({ _id: userDoc._id }, { $set: updateSet });
  await grants.updateOne(
    { _id: insertResult.insertedId },
    { $set: { claimedAt: now, claimedUserId: resolvedId } }
  );
  const inviteCodes = await ensurePersonalInviteCodes(db, {
    userId: resolvedId,
    username: resolvedUsername,
    quota: grantsInviteQuota,
    chainDepth: 0,
    createdBy: input.actor,
  });

  return {
    granted: true,
    appliedImmediately: true,
    userId: resolvedId,
    username: resolvedUsername,
    role: input.role,
    inviteCodes,
  };
}

/** Revoke a code and/or a user's access grant. */
export async function revokeWorldAccess(
  db: Db,
  input: { code?: string; userId?: string; username?: string; actor: string }
): Promise<{ codesRevoked: number; grantsRevoked: number; userRevoked: boolean }> {
  await ensureWorldAccessIndexes(db);
  const now = new Date();
  let codesRevoked = 0;
  let grantsRevoked = 0;
  let userRevoked = false;

  if (input.code) {
    const code = normalizeAccessCode(input.code);
    if (!code) throw new Error("Enter a valid access code to revoke.");
    const result = await worldAccessCodesCollection<WorldAccessCodeDoc>(db).updateOne(
      { code, revokedAt: null },
      { $set: { revokedAt: now, revokedBy: input.actor } }
    );
    codesRevoked = result.modifiedCount;
  }

  const rawUserId = input.userId?.trim();
  const rawUsername = input.username?.trim();
  if (rawUserId || rawUsername) {
    if (rawUserId && !isHexObjectId(rawUserId)) {
      throw new Error("userId must be a 24-character hex string.");
    }
    const grantOr: Document[] = [];
    if (rawUserId) grantOr.push({ userId: rawUserId.toLowerCase() });
    if (rawUsername) grantOr.push({ usernameLower: rawUsername.toLowerCase() });
    const gResult = await worldAccessGrantsCollection<WorldAccessGrantDoc>(db).updateMany(
      { revokedAt: null, $or: grantOr },
      { $set: { revokedAt: now, revokedBy: input.actor } }
    );
    grantsRevoked = gResult.modifiedCount;

    const userLookup = rawUserId
      ? { _id: new ObjectId(rawUserId.toLowerCase()) }
      : { username: rawUsername!.toLowerCase() };
    const uResult = await usersCollection<Document>(db).updateOne(
      { ...userLookup, isAdmin: { $ne: true }, role: { $ne: "admin" } },
      { $unset: { worldAccessGrantedAt: "" }, $set: { updatedAt: now } }
    );
    userRevoked = uResult.modifiedCount > 0;
  }

  return { codesRevoked, grantsRevoked, userRevoked };
}

/** Return aggregate counts plus optional lookup details for a code or user. */
export async function getWorldAccessStatus(
  db: Db,
  input: { code?: string; userId?: string; username?: string; limit?: number }
) {
  await ensureWorldAccessIndexes(db);
  const codes = worldAccessCodesCollection<WorldAccessCodeDoc>(db);
  const grants = worldAccessGrantsCollection<WorldAccessGrantDoc>(db);
  const users = usersCollection<Document>(db);
  const limit = Math.max(1, Math.min(100, Math.floor(input.limit ?? 20)));

  const [admittedUsers, totalCodes, activeCodes, pendingGrants, recentCodeDocs] = await Promise.all(
    [
      users.countDocuments({
        $or: [
          { worldAccessGrantedAt: { $exists: true, $ne: null } },
          { isAdmin: true },
          { role: { $in: ["admin", "moderator"] } },
        ],
      }),
      codes.countDocuments({}),
      codes.countDocuments({
        revokedAt: null,
        $expr: { $lt: ["$usesCount", "$maxUses"] },
      }),
      grants.countDocuments({ revokedAt: null, claimedAt: { $exists: false } }),
      codes.find({}).sort({ createdAt: -1 }).limit(limit).toArray(),
    ]
  );

  let codeLookup: Document | null = null;
  if (input.code) {
    const normalized = normalizeAccessCode(input.code);
    if (normalized) {
      const found = await codes.findOne({ code: normalized });
      if (found) {
        codeLookup = {
          ...formatPublicInvite(found),
          kind: found.kind,
          ownerUserId: found.ownerUserId ?? null,
          ownerUsername: found.ownerUsername ?? null,
          note: found.note ?? null,
          createdBy: found.createdBy,
          createdAt: found.createdAt,
          usedByUserIds: found.usedByUserIds ?? [],
          revokedAt: found.revokedAt,
        };
      }
    }
  }

  let userLookup: Document | null = null;
  if (input.userId || input.username) {
    const rawId = input.userId?.trim().toLowerCase();
    const rawName = input.username?.trim().toLowerCase();
    const userFilter =
      rawId && isHexObjectId(rawId) ? { _id: new ObjectId(rawId) } : { username: rawName };
    const foundUser = await users.findOne(userFilter, {
      projection: {
        username: 1,
        displayName: 1,
        role: 1,
        isAdmin: 1,
        worldAccessGrantedAt: 1,
        worldAccessGrantedBy: 1,
        worldAccessCodeUsed: 1,
        worldAccessInvitedByUserId: 1,
        worldAccessChainDepth: 1,
      },
    });
    const grantOr: Document[] = [];
    if (rawId) grantOr.push({ userId: rawId });
    if (rawName) grantOr.push({ usernameLower: rawName });
    const matchingGrants = grantOr.length
      ? await grants.find({ $or: grantOr }).sort({ createdAt: -1 }).limit(10).toArray()
      : [];
    const ownedCodes = foundUser
      ? await codes.find({ ownerUserId: String(foundUser._id) }).toArray()
      : [];
    userLookup = {
      user: foundUser
        ? {
            id: String(foundUser._id),
            username: foundUser.username,
            displayName: foundUser.displayName ?? foundUser.username,
            role: foundUser.role,
            isAdmin: foundUser.isAdmin === true,
            admitted: isUserAdmittedToWorld({
              role: typeof foundUser.role === "string" ? foundUser.role : undefined,
              isAdmin: foundUser.isAdmin === true,
              worldAccessGrantedAt: foundUser.worldAccessGrantedAt as Date | null | undefined,
            }),
            worldAccessGrantedAt: foundUser.worldAccessGrantedAt ?? null,
            worldAccessGrantedBy: foundUser.worldAccessGrantedBy ?? null,
            worldAccessCodeUsed: foundUser.worldAccessCodeUsed ?? null,
            worldAccessInvitedByUserId: foundUser.worldAccessInvitedByUserId ?? null,
            worldAccessChainDepth: foundUser.worldAccessChainDepth ?? null,
          }
        : null,
      inviteCodes: ownedCodes.map(formatPublicInvite),
      grants: matchingGrants.map((g) => ({
        userId: g.userId ?? null,
        username: g.username ?? null,
        role: g.role ?? null,
        grantsInviteQuota: g.grantsInviteQuota,
        grantedBy: g.grantedBy,
        createdAt: g.createdAt,
        claimedAt: g.claimedAt ?? null,
        revokedAt: g.revokedAt,
        note: g.note ?? null,
      })),
    };
  }

  return {
    counts: { admittedUsers, totalCodes, activeCodes, pendingGrants },
    codeLookup,
    userLookup,
    recentCodes: recentCodeDocs.map((doc) => ({
      ...formatPublicInvite(doc),
      kind: doc.kind,
      ownerUsername: doc.ownerUsername ?? null,
      createdBy: doc.createdBy,
      note: doc.note ?? null,
      createdAt: doc.createdAt,
    })),
  };
}

export { formatPublicInvite as toPublicInvite };
