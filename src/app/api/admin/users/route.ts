import { NextResponse } from "next/server";
import { handleRouteError } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { withAdminAuth } from "@/lib/api/withAdminAuth";
import { parseBoundedIntParam } from "@/lib/api/validate";
import type { Character } from "@/lib/db/types/character";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { User } from "@/lib/db/types/user";
import {
  eligibleIdentitySignals,
  type IdentitySignalEligibility,
} from "@/lib/auth/identitySignals";
import { loadRecentIdentityValues } from "@/lib/identityHistory/recentValues";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { isAppleLinked } from "@/lib/admin/appleLink";
import { usersCollection } from "@/lib/db/repositories/users";

export interface UserWithCharacter {
  id: string;
  username: string;
  email: string;
  role: string;
  isAdmin: boolean;
  isBanned: boolean;
  singleplayerEntitled: boolean;
  sandboxAccessGranted: boolean;
  vpnWhitelisted: boolean;
  characterId: string | null;
  characterName: string | null;
  party: string | null;
  registrationIp: string | null;
  lastKnownIp: string | null;
  lastAuthToken: string | null;
  registrationFingerprint: string | null;
  lastFingerprint: string | null;
  fingerprintCount: number;
  /** Values seen in the last 90 days, including ones this account has rotated
   * away from. Consumed by the duplicate grouper so rotation stops defeating it. */
  historicalIps: string[];
  historicalFingerprints: string[];
  trackingId: string | null;
  deviceKey: string | null;
  lastDevice: "mobile" | "tablet" | "desktop" | null;
  lastLogin: string | null;
  lastLogout: string | null;
  createdAt: string;
  discordId: string | null;
  discordUsername: string | null;
  /** Boolean only; the Apple id never leaves the server. */
  appleLinked: boolean;
  modNote: string | null;
  latestModNote: string | null;
  ipDetails?: User["ipDetails"] | null;
  /** Per-signal matching eligibility. Consumed only by the duplicate-group
   * builder; the users table renders the raw values above unchanged. */
  signalEligibility: IdentitySignalEligibility;
}

// GET /api/admin/users — List users (newest first) with their associated character data.
// Auth: requireAdmin
// Query: ?limit (default 500, max 2000), ?offset (default 0)
// Errors: 403
export const GET = withAdminAuth(async (_auth, request: Request) => {
  try {
    const { searchParams } = new URL(request.url);
    const limit = parseBoundedIntParam(searchParams, "limit", 500, 1, 2000);
    const offset = Math.max(0, parseInt(searchParams.get("offset") ?? "0", 10) || 0);

    const db = await getDb();

    // Fetch users sorted by creation date (newest first), bounded by limit/offset.
    const [users, total] = await Promise.all([
      usersCollection(db).find({}).sort({ createdAt: -1 }).skip(offset).limit(limit).toArray(),
      usersCollection(db).countDocuments(),
    ]);

    // Fetch only the characters for users in this page (avoids loading the
    // entire characters collection on busy servers).
    const characters = await charactersCollection(db)
      .find({ userId: { $in: users.map((u) => u._id) } })
      .toArray();

    // Create a map of userId to character for quick lookup
    const characterMap = new Map<string, Character>();
    for (const char of characters) {
      characterMap.set(char.userId.toString(), char);
    }

    // Build party name lookup: "countryId:sequentialId" → party name
    const parties = await politicalPartiesCollection(db)
      .find({}, { projection: { sequentialId: 1, countryId: 1, name: 1 } })
      .toArray();
    const partyNameMap = new Map<string, string>(
      parties.map((p) => [`${p.countryId}:${p.sequentialId}`, p.name])
    );

    function resolvePartyName(char: Character | undefined): string | null {
      if (!char?.party) return null;
      const numeric = parseInt(char.party, 10);
      if (!isNaN(numeric) && char.countryId) {
        return partyNameMap.get(`${char.countryId}:${numeric}`) ?? char.party;
      }
      return char.party;
    }

    // One instant for the whole page so every row is judged against the same
    // cutoff boundary — both the scalar eligibility below and the identity
    // history window.
    const now = new Date();

    const recentIdentity = await loadRecentIdentityValues(
      db,
      users.map((u) => u._id),
      now
    );

    // Combine user and character data
    const usersWithCharacters: UserWithCharacter[] = users.map((user) => {
      const character = characterMap.get(user._id.toString());
      return {
        id: user._id.toString(),
        username: user.username,
        email: user.email,
        role: user.role,
        isAdmin: user.isAdmin || false,
        isBanned: user.isBanned || false,
        singleplayerEntitled: Boolean(user.singleplayerEntitledAt),
        sandboxAccessGranted: Boolean(user.sandboxAccessGrantedAt),
        vpnWhitelisted: user.vpnWhitelisted === true,
        characterId: character?._id?.toString() || null,
        characterName: character?.name || null,
        party: resolvePartyName(character),
        registrationIp: user.registrationIp || null,
        lastKnownIp: user.lastKnownIp || null,
        lastAuthToken: user.lastAuthToken || null,
        registrationFingerprint: user.registrationFingerprint || null,
        lastFingerprint: user.lastFingerprint || null,
        fingerprintCount: user.fingerprintHistory?.length || 0,
        historicalIps: recentIdentity.get(user._id.toString())?.ips ?? [],
        historicalFingerprints: recentIdentity.get(user._id.toString())?.fingerprints ?? [],
        trackingId: user.trackingId || null,
        deviceKey: user.deviceKey || null,
        lastDevice: user.lastDevice ?? null,
        lastLogin: user.lastLogin?.toISOString() || null,
        lastLogout: user.lastLogout?.toISOString() || null,
        createdAt: user.createdAt.toISOString(),
        discordId: user.discordId || null,
        discordUsername: user.discordUsername || null,
        appleLinked: isAppleLinked(user),
        modNote: user.modNote || null,
        latestModNote: user.modNotes?.at(-1)?.text ?? user.modNote ?? null,
        ipDetails: user.ipDetails ?? null,
        // Annotation only, emitted values are unchanged. Nulling ineligible
        // signals here would blank the Registration IP / Last Known IP columns
        // for accounts inactive 30+ days, a forensic regression.
        signalEligibility: eligibleIdentitySignals(user, now),
      };
    });

    return NextResponse.json({
      users: usersWithCharacters,
      total,
      limit,
      offset,
    });
  } catch (error) {
    return handleRouteError(error);
  }
});
