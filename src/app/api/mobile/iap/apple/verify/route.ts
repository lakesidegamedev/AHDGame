import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { verifyAppleSignedTransaction } from "@/lib/appleIap";
import {
  applyPatreonStatus,
  getGracePeriodEnd,
  startPatreonGracePeriod,
} from "@/lib/patreon/service";
import { usersCollection } from "@/lib/db/repositories/users";

const NO_STORE = { "Cache-Control": "no-store" };

const bodySchema = z.object({
  signedTransaction: z.string().min(32).max(32768),
});

// POST /api/mobile/iap/apple/verify
// Verifies a StoreKit 2 JWS signed transaction from the iOS app and activates
// the matching supporter tier on the authenticated player's account.
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const verified = verifyAppleSignedTransaction(parsed.data.signedTransaction);
    if (!verified.ok) {
      return errorResponse(400, "Invalid App Store transaction", {
        extra: { ok: false, reason: verified.reason },
      });
    }

    const tx = verified.transaction;
    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);
    const user = await usersCollection(db).findOne({ _id: userId }, { projection: { _id: 1 } });
    if (!user) {
      return errorResponse(404, "User not found");
    }

    const now = new Date();
    if (tx.revoked || (tx.expiresAt && tx.expiresAt.getTime() <= now.getTime())) {
      await startPatreonGracePeriod(db, userId, now);
      return NextResponse.json(
        { ok: true, active: false, tier: null, status: tx.revoked ? "revoked" : "expired" },
        { headers: NO_STORE }
      );
    }

    const expiresAt = tx.expiresAt ? getGracePeriodEnd(tx.expiresAt) : null;
    await applyPatreonStatus(db, {
      userId,
      tier: tx.tier,
      expiresAt,
      adsDisabledDefault: true,
      provider: "apple",
    });

    await usersCollection(db).updateOne(
      { _id: userId },
      { $set: { appleOriginalTransactionId: tx.originalTransactionId } }
    );

    return NextResponse.json(
      {
        ok: true,
        active: true,
        tier: tx.tier,
        expiresAt: tx.expiresAt ? tx.expiresAt.toISOString() : null,
      },
      { headers: NO_STORE }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
