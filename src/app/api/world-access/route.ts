import { NextResponse } from "next/server";
import { ObjectId, type Document } from "mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { withNoStore } from "@/lib/api/withNoStore";
import { authConfig } from "@/lib/config/auth";
import { getDb } from "@/lib/mongodb";
import { usersCollection } from "@/lib/db/repositories/users";
import {
  applyPendingWorldAccessGrant,
  ensurePersonalInviteCodes,
  isUserAdmittedToWorld,
} from "@/lib/auth/worldAccess";
import { needsWorldAccessHint } from "@/lib/auth/worldAccessGate";
import { setWorldAccessGateCookie } from "@/lib/auth/worldAccessGateCookie";
import { cookies } from "next/headers";

/** GET /api/world-access: return the signed-in user's admission state and personal invite codes. */
export const GET = withNoStore(async () => {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    let userDoc = await usersCollection<Document>(db).findOne({
      _id: new ObjectId(auth.user.userId),
    });
    if (!userDoc) return errorResponse(404, "Account not found");

    const gateEnabled = authConfig.worldAccessGateEnabled();
    if (gateEnabled) {
      userDoc = await applyPendingWorldAccessGrant(db, userDoc);
    }

    const granted = isUserAdmittedToWorld({
      role: typeof userDoc.role === "string" ? userDoc.role : undefined,
      isAdmin: userDoc.isAdmin === true,
      worldAccessGrantedAt: userDoc.worldAccessGrantedAt as Date | null | undefined,
    });

    const inviteCodes = granted
      ? await ensurePersonalInviteCodes(db, {
          userId: auth.user.userId,
          username: typeof userDoc.username === "string" ? userDoc.username : auth.user.username,
          quota: 1,
          chainDepth:
            typeof userDoc.worldAccessChainDepth === "number" ? userDoc.worldAccessChainDepth : 0,
        })
      : [];

    const cookieStore = await cookies();
    await setWorldAccessGateCookie(
      cookieStore,
      needsWorldAccessHint({
        gateEnabled,
        role: typeof userDoc.role === "string" ? userDoc.role : "player",
        isAdmin: userDoc.isAdmin === true,
        hasWorldAccess: granted,
      })
    );

    return NextResponse.json({
      gateEnabled,
      granted,
      grantedBy:
        typeof userDoc.worldAccessGrantedBy === "string" ? userDoc.worldAccessGrantedBy : null,
      codeUsed:
        typeof userDoc.worldAccessCodeUsed === "string" ? userDoc.worldAccessCodeUsed : null,
      chainDepth:
        typeof userDoc.worldAccessChainDepth === "number" ? userDoc.worldAccessChainDepth : 0,
      inviteCodes,
    });
  } catch (error) {
    return handleRouteError(error);
  }
});
