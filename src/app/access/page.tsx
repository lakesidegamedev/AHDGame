import type { Metadata } from "next";
import { ObjectId, type Document } from "mongodb";
import { getAuthUser } from "@/lib/auth";
import { authConfig } from "@/lib/config/auth";
import { getDb } from "@/lib/mongodb";
import { usersCollection } from "@/lib/db/repositories/users";
import {
  applyPendingWorldAccessGrant,
  ensurePersonalInviteCodes,
  isUserAdmittedToWorld,
  type PublicInviteCode,
} from "@/lib/auth/worldAccess";
import { logger } from "@/lib/observability/logger";
import { getSiteBrand } from "@/lib/branding";
import { getCachedWorldFlags } from "@/lib/world/loadWorldFlags";
import { loadCreatorSeatOffer, type CreatorSeatOffer } from "@/lib/creatorSeats/creatorSeat";
import { AccessClient } from "./AccessClient";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  let siteBrand = getSiteBrand("rp");
  try {
    const db = await getDb();
    const worldFlags = await getCachedWorldFlags(db);
    siteBrand = getSiteBrand(worldFlags.regionMode);
  } catch {
    // Default to A World Divided on the /access route.
  }
  return {
    title: `Access & Invite Codes | ${siteBrand}`,
    description: "Redeem your access or invite code and share your personal invite.",
  };
}

export default async function AccessPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string | string[] }>;
}) {
  const params = await searchParams;
  const initialCode = typeof params.code === "string" ? params.code.trim() : "";
  const gateEnabled = authConfig.worldAccessGateEnabled();
  const brokerSsoEnabled = authConfig.brokerSsoEnabled();
  const user = await getAuthUser();

  if (!user) {
    return (
      <AccessClient
        signedIn={false}
        gateEnabled={gateEnabled}
        brokerSsoEnabled={brokerSsoEnabled}
        granted={false}
        initialCode={initialCode}
        inviteCodes={[]}
      />
    );
  }

  let granted = !gateEnabled || user.isAdmin === true || user.role === "moderator";
  let inviteCodes: PublicInviteCode[] = [];
  let hasCharacter = false;
  let grantedBy: string | null = null;
  let creatorSeatOffer: CreatorSeatOffer | null = null;

  try {
    const db = await getDb();
    const userOid = new ObjectId(user.userId);
    let userDoc = await usersCollection<Document>(db).findOne({ _id: userOid });
    if (userDoc) {
      if (gateEnabled) {
        userDoc = await applyPendingWorldAccessGrant(db, userDoc);
      }
      granted = isUserAdmittedToWorld({
        role: typeof userDoc.role === "string" ? userDoc.role : undefined,
        isAdmin: userDoc.isAdmin === true,
        worldAccessGrantedAt: userDoc.worldAccessGrantedAt as Date | null | undefined,
      });
      grantedBy =
        typeof userDoc.worldAccessGrantedBy === "string" ? userDoc.worldAccessGrantedBy : null;
      hasCharacter = Boolean(userDoc.activeCharacterId);
      if (initialCode) {
        creatorSeatOffer = await loadCreatorSeatOffer(db, {
          rawCode: initialCode,
          userId: user.userId,
          characterId: userDoc.activeCharacterId ? String(userDoc.activeCharacterId) : null,
        });
      }
      if (granted) {
        inviteCodes = await ensurePersonalInviteCodes(db, {
          userId: user.userId,
          username: typeof userDoc.username === "string" ? userDoc.username : user.username,
          quota: 1,
          chainDepth:
            typeof userDoc.worldAccessChainDepth === "number" ? userDoc.worldAccessChainDepth : 0,
        });
      }
    }
  } catch (error) {
    logger.error("access", "Failed to load world access state", { error });
  }

  return (
    <AccessClient
      signedIn={true}
      username={user.username}
      gateEnabled={gateEnabled}
      brokerSsoEnabled={brokerSsoEnabled}
      granted={granted}
      grantedBy={grantedBy}
      hasCharacter={hasCharacter}
      initialCode={initialCode}
      inviteCodes={inviteCodes}
      creatorSeatOffer={creatorSeatOffer}
    />
  );
}
