import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import {
  appleAppAccountTokenForUserId,
  isAppleIapEnvironmentAllowed,
  verifyAppleSignedTransaction,
} from "@/lib/appleIap";
import { applyPatreonStatus } from "@/lib/patreon/service";
import { isPatreonActive } from "@/lib/db/types/patreon";
import { usersCollection } from "@/lib/db/repositories/users";

const NO_STORE = { "Cache-Control": "no-store" };

const bodySchema = z.object({
  signedTransaction: z.string().min(32).max(32768),
});

// GET /api/mobile/iap/apple/verify
// Returns the authenticated player's deterministic App Store account token and current tier.
export async function GET() {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);
    const user = await usersCollection(db).findOne(
      { _id: userId },
      {
        projection: {
          patreonTier: 1,
          patreonExpiresAt: 1,
          supporterProvider: 1,
          appleAppAccountToken: 1,
        },
      }
    );
    if (!user) {
      return errorResponse(404, "User not found");
    }

    const expectedToken = appleAppAccountTokenForUserId(auth.user.userId);
    if (!auth.user.readOnlyPreview && user.appleAppAccountToken !== expectedToken) {
      await usersCollection(db).updateOne(
        { _id: userId },
        { $set: { appleAppAccountToken: expectedToken } }
      );
    }

    const active = isPatreonActive(user.patreonTier ?? null, user.patreonExpiresAt ?? null);
    return NextResponse.json(
      {
        ok: true,
        appAccountToken: expectedToken,
        active,
        tier: active ? (user.patreonTier ?? null) : null,
        supporterProvider: active ? (user.supporterProvider ?? null) : null,
        expiresAt: user.patreonExpiresAt ? user.patreonExpiresAt.toISOString() : null,
      },
      { headers: NO_STORE }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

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
    if (!isAppleIapEnvironmentAllowed(tx.environment)) {
      return errorResponse(400, "Sandbox transactions are not accepted in production", {
        extra: { ok: false, reason: "sandbox_not_allowed" },
      });
    }
    const expectedToken = appleAppAccountTokenForUserId(auth.user.userId);
    if (tx.appAccountToken && tx.appAccountToken !== expectedToken) {
      return errorResponse(403, "Transaction belongs to another account", {
        extra: { ok: false, reason: "account_token_mismatch" },
      });
    }

    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);
    const user = await usersCollection(db).findOne(
      { _id: userId },
      {
        projection: {
          _id: 1,
          patreonTier: 1,
          patreonExpiresAt: 1,
          supporterProvider: 1,
          appleLastTransactionSignedAt: 1,
        },
      }
    );
    if (!user) {
      return errorResponse(404, "User not found");
    }

    // Never allow one Apple subscription to be attached to two accounts.
    const existingOwner = await usersCollection(db).findOne(
      {
        appleOriginalTransactionId: tx.originalTransactionId,
        _id: { $ne: userId },
      },
      { projection: { _id: 1 } }
    );
    if (existingOwner) {
      return errorResponse(409, "This subscription is already linked to another account", {
        extra: { ok: false, reason: "transaction_owned_by_other_user" },
      });
    }

    const now = new Date();
    const lastSigned = user.appleLastTransactionSignedAt?.getTime() ?? 0;
    if (!tx.revoked && tx.signedDate && tx.signedDate.getTime() < lastSigned) {
      const stillActive = isPatreonActive(user.patreonTier ?? null, user.patreonExpiresAt ?? null);
      return NextResponse.json(
        {
          ok: true,
          active: stillActive,
          tier: stillActive ? (user.patreonTier ?? null) : null,
          stale: true,
        },
        { headers: NO_STORE }
      );
    }

    if (tx.revoked || (tx.expiresAt && tx.expiresAt.getTime() <= now.getTime())) {
      // Never clobber an active Patreon, Stripe, or bot grant with an old Apple receipt.
      if (user.supporterProvider === "apple") {
        await usersCollection(db).updateOne(
          { _id: userId },
          {
            $set: {
              patreonTier: null,
              supporterProvider: null,
              patreonExpiresAt: now,
              appleEnvironment: tx.environment,
              ...(tx.signedDate ? { appleLastTransactionSignedAt: tx.signedDate } : {}),
            },
            $unset: {
              patreonProfileBorder: "",
              patreonHighlightColor: "",
            },
          }
        );
      }
      return NextResponse.json(
        {
          ok: true,
          active: false,
          tier: null,
          status: tx.revoked ? "revoked" : "expired",
          environment: tx.environment,
        },
        { headers: NO_STORE }
      );
    }

    await applyPatreonStatus(db, {
      userId,
      tier: tx.tier,
      expiresAt: tx.expiresAt,
      adsDisabledDefault: true,
      provider: "apple",
    });

    await usersCollection(db).updateOne(
      { _id: userId },
      {
        $set: {
          appleOriginalTransactionId: tx.originalTransactionId,
          appleAppAccountToken: expectedToken,
          appleEnvironment: tx.environment,
          ...(tx.signedDate ? { appleLastTransactionSignedAt: tx.signedDate } : {}),
        },
      }
    );

    return NextResponse.json(
      {
        ok: true,
        active: true,
        tier: tx.tier,
        expiresAt: tx.expiresAt ? tx.expiresAt.toISOString() : null,
        environment: tx.environment,
      },
      { headers: NO_STORE }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
