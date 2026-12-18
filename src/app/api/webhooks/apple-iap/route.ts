import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { verifyAppleSignedJwsPayload, verifyAppleSignedTransaction } from "@/lib/appleIap";
import {
  applyPatreonStatus,
  getGracePeriodEnd,
  startPatreonGracePeriod,
} from "@/lib/patreon/service";
import { usersCollection } from "@/lib/db/repositories/users";

const NO_STORE = { "Cache-Control": "no-store" };

const webhookSchema = z.object({
  signedPayload: z.string().min(32).max(65536),
});

const ACTIVE_TYPES = new Set([
  "SUBSCRIBED",
  "DID_RENEW",
  "DID_CHANGE_RENEWAL_PREF",
  "OFFER_REDEEMED",
  "RENEWAL_EXTENDED",
]);

const INACTIVE_TYPES = new Set(["EXPIRED", "REVOKE", "REFUND", "GRACE_PERIOD_EXPIRED"]);

// POST /api/webhooks/apple-iap
// App Store Server Notifications V2 webhook. Verifies the outer Apple-signed JWS
// notification and inner signedTransactionInfo, then keeps the linked user's
// supporter tier in sync across renewals, upgrades, cancellations, and refunds.
export async function POST(request: Request) {
  try {
    const parsed = await parseJsonBody(request, webhookSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const outer = verifyAppleSignedJwsPayload(parsed.data.signedPayload);
    if (!outer.ok) {
      return errorResponse(400, "Invalid Apple notification signature", {
        extra: { ok: false, reason: outer.reason },
      });
    }

    const notificationType =
      typeof outer.payload.notificationType === "string" ? outer.payload.notificationType : "";
    const data =
      typeof outer.payload.data === "object" && outer.payload.data !== null
        ? (outer.payload.data as Record<string, unknown>)
        : null;
    const signedTx =
      data && typeof data.signedTransactionInfo === "string" ? data.signedTransactionInfo : null;

    if (!signedTx) {
      return NextResponse.json(
        { ok: true, ignored: true, notificationType },
        { headers: NO_STORE }
      );
    }

    const inner = verifyAppleSignedTransaction(signedTx);
    if (!inner.ok) {
      return errorResponse(400, "Invalid Apple transaction signature", {
        extra: { ok: false, reason: inner.reason },
      });
    }

    const tx = inner.transaction;
    const db = await getDb();
    const user = await usersCollection(db).findOne(
      { appleOriginalTransactionId: tx.originalTransactionId },
      { projection: { _id: 1 } }
    );
    if (!user) {
      return NextResponse.json(
        { ok: true, matched: false, notificationType },
        { headers: NO_STORE }
      );
    }

    const now = new Date();
    if (
      INACTIVE_TYPES.has(notificationType) ||
      tx.revoked ||
      (tx.expiresAt && tx.expiresAt.getTime() <= now.getTime())
    ) {
      await startPatreonGracePeriod(db, user._id, now);
      return NextResponse.json(
        { ok: true, status: "grace_period", notificationType },
        { headers: NO_STORE }
      );
    }

    if (ACTIVE_TYPES.has(notificationType)) {
      const expiresAt = tx.expiresAt ? getGracePeriodEnd(tx.expiresAt) : null;
      await applyPatreonStatus(db, {
        userId: user._id,
        tier: tx.tier,
        expiresAt,
        adsDisabledDefault: true,
        provider: "apple",
      });
      return NextResponse.json(
        { ok: true, status: "active", tier: tx.tier, notificationType },
        { headers: NO_STORE }
      );
    }

    return NextResponse.json({ ok: true, ignored: true, notificationType }, { headers: NO_STORE });
  } catch (error) {
    return handleRouteError(error);
  }
}
