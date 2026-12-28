import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import {
  isAppleIapEnvironmentAllowed,
  validateAppleNotificationBundleId,
  verifyAppleSignedJwsPayload,
  verifyAppleSignedTransaction,
} from "@/lib/appleIap";
import { applyPatreonStatus } from "@/lib/patreon/service";
import { usersCollection } from "@/lib/db/repositories/users";

const NO_STORE = { "Cache-Control": "no-store" };

const webhookSchema = z.object({
  signedPayload: z.string().min(32).max(65536),
});

const ACTIVE_TYPES = new Set(["SUBSCRIBED", "DID_RENEW", "OFFER_REDEEMED", "RENEWAL_EXTENDED"]);

const IMMEDIATE_REVOKE_TYPES = new Set(["REVOKE", "REFUND"]);
const EXPIRED_TYPES = new Set(["EXPIRED", "GRACE_PERIOD_EXPIRED"]);

function parseSignedDate(payload: Record<string, unknown>): Date | null {
  const raw = payload.signedDate;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return null;
  return new Date(raw);
}

// POST /api/webhooks/apple-iap
// App Store Server Notifications V2 webhook. Verifies the outer Apple-signed JWS
// notification and inner signedTransactionInfo against the pinned Apple Root CA - G3,
// then keeps the linked user's supporter tier in sync across renewals, upgrades,
// expirations, and refunds without clobbering other billing providers.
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
    const subtype = typeof outer.payload.subtype === "string" ? outer.payload.subtype : "";
    const notificationUuid =
      typeof outer.payload.notificationUUID === "string" ? outer.payload.notificationUUID : null;
    const outerSignedDate = parseSignedDate(outer.payload);

    if (notificationType === "TEST") {
      return NextResponse.json({ ok: true, test: true, notificationType }, { headers: NO_STORE });
    }

    const data =
      typeof outer.payload.data === "object" && outer.payload.data !== null
        ? (outer.payload.data as Record<string, unknown>)
        : null;
    if (!validateAppleNotificationBundleId(data)) {
      return errorResponse(400, "Invalid Apple notification bundle", {
        extra: { ok: false, reason: "bundle_mismatch" },
      });
    }

    const signedTx =
      data && typeof data.signedTransactionInfo === "string" ? data.signedTransactionInfo : null;
    if (!signedTx) {
      return NextResponse.json(
        { ok: true, ignored: true, notificationType },
        { headers: NO_STORE }
      );
    }

    const dataEnvironment =
      data && typeof data.environment === "string" ? data.environment : "Production";
    if (!isAppleIapEnvironmentAllowed(dataEnvironment)) {
      return errorResponse(400, "Sandbox notifications are not accepted in production", {
        extra: { ok: false, reason: "sandbox_not_allowed" },
      });
    }

    const inner = verifyAppleSignedTransaction(signedTx);
    if (!inner.ok) {
      return errorResponse(400, "Invalid Apple transaction signature", {
        extra: { ok: false, reason: inner.reason },
      });
    }

    const tx = inner.transaction;
    if (!isAppleIapEnvironmentAllowed(tx.environment)) {
      return errorResponse(400, "Sandbox transactions are not accepted in production", {
        extra: { ok: false, reason: "sandbox_not_allowed" },
      });
    }
    const db = await getDb();
    let user = await usersCollection(db).findOne(
      { appleOriginalTransactionId: tx.originalTransactionId },
      {
        projection: {
          _id: 1,
          supporterProvider: 1,
          appleLastNotificationUuid: 1,
          appleLastNotificationSignedAt: 1,
        },
      }
    );
    if (!user && tx.appAccountToken) {
      user = await usersCollection(db).findOne(
        { appleAppAccountToken: tx.appAccountToken },
        {
          projection: {
            _id: 1,
            supporterProvider: 1,
            appleLastNotificationUuid: 1,
            appleLastNotificationSignedAt: 1,
          },
        }
      );
    }
    if (!user) {
      return NextResponse.json(
        { ok: true, matched: false, notificationType },
        { headers: NO_STORE }
      );
    }

    if (notificationUuid && user.appleLastNotificationUuid === notificationUuid) {
      return NextResponse.json(
        { ok: true, duplicate: true, notificationType },
        { headers: NO_STORE }
      );
    }
    const lastNotificationAt = user.appleLastNotificationSignedAt?.getTime() ?? 0;
    if (
      !IMMEDIATE_REVOKE_TYPES.has(notificationType) &&
      outerSignedDate &&
      outerSignedDate.getTime() < lastNotificationAt
    ) {
      return NextResponse.json({ ok: true, stale: true, notificationType }, { headers: NO_STORE });
    }

    const metaUpdate: Record<string, unknown> = {
      appleOriginalTransactionId: tx.originalTransactionId,
      appleEnvironment: tx.environment,
      ...(notificationUuid ? { appleLastNotificationUuid: notificationUuid } : {}),
      ...(outerSignedDate ? { appleLastNotificationSignedAt: outerSignedDate } : {}),
    };

    const now = new Date();
    const isRevoke = IMMEDIATE_REVOKE_TYPES.has(notificationType) || tx.revoked;
    const isExpired =
      EXPIRED_TYPES.has(notificationType) ||
      (tx.expiresAt !== null && tx.expiresAt.getTime() <= now.getTime());

    if (isRevoke || isExpired) {
      // Never revoke an active Patreon, Stripe, or bot grant from an Apple notification.
      if (user.supporterProvider === "apple") {
        await usersCollection(db).updateOne(
          { _id: user._id },
          {
            $set: {
              ...metaUpdate,
              patreonTier: null,
              supporterProvider: null,
              patreonExpiresAt: now,
            },
            $unset: {
              patreonProfileBorder: "",
              patreonHighlightColor: "",
            },
          }
        );
        return NextResponse.json(
          {
            ok: true,
            status: isRevoke ? "revoked" : "expired",
            notificationType,
          },
          { headers: NO_STORE }
        );
      }
      await usersCollection(db).updateOne({ _id: user._id }, { $set: metaUpdate });
      return NextResponse.json(
        { ok: true, ignored: true, reason: "other_provider", notificationType },
        { headers: NO_STORE }
      );
    }

    // Downgrades take effect at the next renewal cycle (DID_RENEW). Only apply UPGRADE immediately.
    if (notificationType === "DID_CHANGE_RENEWAL_PREF" && subtype !== "UPGRADE") {
      await usersCollection(db).updateOne({ _id: user._id }, { $set: metaUpdate });
      return NextResponse.json(
        { ok: true, ignored: true, reason: "pending_renewal_change", notificationType },
        { headers: NO_STORE }
      );
    }

    if (
      ACTIVE_TYPES.has(notificationType) ||
      (notificationType === "DID_CHANGE_RENEWAL_PREF" && subtype === "UPGRADE")
    ) {
      await applyPatreonStatus(db, {
        userId: user._id,
        tier: tx.tier,
        expiresAt: tx.expiresAt,
        adsDisabledDefault: true,
        provider: "apple",
      });
      await usersCollection(db).updateOne({ _id: user._id }, { $set: metaUpdate });
      return NextResponse.json(
        { ok: true, status: "active", tier: tx.tier, notificationType },
        { headers: NO_STORE }
      );
    }

    await usersCollection(db).updateOne({ _id: user._id }, { $set: metaUpdate });
    return NextResponse.json({ ok: true, ignored: true, notificationType }, { headers: NO_STORE });
  } catch (error) {
    return handleRouteError(error);
  }
}
