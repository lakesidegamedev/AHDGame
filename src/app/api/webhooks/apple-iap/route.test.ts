import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { APPLE_IAP_BUNDLE_ID } from "@/lib/appleIap";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  verifyOuter: vi.fn(),
  verifyInner: vi.fn(),
  applyPatreonStatus: vi.fn(),
  findOne: vi.fn(),
  updateOne: vi.fn(),
}));

vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/appleIap", async (orig) => {
  const mod = await orig<typeof import("@/lib/appleIap")>();
  return {
    ...mod,
    verifyAppleSignedJwsPayload: mocks.verifyOuter,
    verifyAppleSignedTransaction: mocks.verifyInner,
  };
});
vi.mock("@/lib/patreon/service", () => ({ applyPatreonStatus: mocks.applyPatreonStatus }));
vi.mock("@/lib/db/repositories/users", () => ({
  usersCollection: () => ({ findOne: mocks.findOne, updateOne: mocks.updateOne }),
}));

import { POST } from "./route";

const USER_ID = new ObjectId("507f1f77bcf86cd799439011");

function makeReq() {
  return new Request("http://localhost/api/webhooks/apple-iap", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ signedPayload: "p".repeat(64) }),
  });
}

describe("POST /api/webhooks/apple-iap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDb.mockResolvedValue({});
    mocks.updateOne.mockResolvedValue({ modifiedCount: 1 });
  });

  it("answers TEST notifications cleanly", async () => {
    mocks.verifyOuter.mockReturnValue({ ok: true, payload: { notificationType: "TEST" } });
    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    expect((await res.json()).test).toBe(true);
  });

  it("rejects mismatched bundleId in outer notification data", async () => {
    mocks.verifyOuter.mockReturnValue({
      ok: true,
      payload: {
        notificationType: "DID_RENEW",
        data: { bundleId: "com.attacker.app", signedTransactionInfo: "t".repeat(64) },
      },
    });
    const res = await POST(makeReq());
    expect(res.status).toBe(400);
    expect(mocks.verifyInner).not.toHaveBeenCalled();
  });

  it("ignores pending downgrade DID_CHANGE_RENEWAL_PREF notifications", async () => {
    mocks.verifyOuter.mockReturnValue({
      ok: true,
      payload: {
        notificationType: "DID_CHANGE_RENEWAL_PREF",
        subtype: "DOWNGRADE",
        notificationUUID: "uuid-1",
        signedDate: Date.now(),
        data: { bundleId: APPLE_IAP_BUNDLE_ID, signedTransactionInfo: "t".repeat(64) },
      },
    });
    mocks.verifyInner.mockReturnValue({
      ok: true,
      transaction: {
        tier: "supporter",
        productId: "net.lakesidegames.ahdclient.supporter.monthly",
        transactionId: "tx1",
        originalTransactionId: "orig1",
        appAccountToken: null,
        expiresAt: new Date(Date.now() + 86_400_000),
        signedDate: new Date(),
        environment: "Production",
        revoked: false,
      },
    });
    mocks.findOne.mockResolvedValueOnce({ _id: USER_ID, supporterProvider: "apple" });
    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    expect((await res.json()).reason).toBe("pending_renewal_change");
    expect(mocks.applyPatreonStatus).not.toHaveBeenCalled();
  });

  it("immediately revokes Apple benefits on REFUND without clobbering Stripe or Patreon", async () => {
    mocks.verifyOuter.mockReturnValue({
      ok: true,
      payload: {
        notificationType: "REFUND",
        notificationUUID: "uuid-2",
        signedDate: Date.now(),
        data: { bundleId: APPLE_IAP_BUNDLE_ID, signedTransactionInfo: "t".repeat(64) },
      },
    });
    mocks.verifyInner.mockReturnValue({
      ok: true,
      transaction: {
        tier: "supporter-plus",
        productId: "net.lakesidegames.ahdclient.supporter_plus.monthly",
        transactionId: "tx2",
        originalTransactionId: "orig2",
        appAccountToken: null,
        expiresAt: new Date(Date.now() + 86_400_000),
        signedDate: new Date(),
        environment: "Production",
        revoked: true,
      },
    });
    mocks.findOne.mockResolvedValueOnce({ _id: USER_ID, supporterProvider: "apple" });
    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe("revoked");
    expect(mocks.updateOne).toHaveBeenCalledWith(
      { _id: USER_ID },
      expect.objectContaining({
        $set: expect.objectContaining({ patreonTier: null, supporterProvider: null }),
      })
    );
  });

  it("rejects Sandbox webhook notifications in production", async () => {
    const prevEnv = process.env.SENTRY_ENVIRONMENT;
    const prevAllow = process.env.APPLE_IAP_ALLOW_SANDBOX;
    try {
      process.env.SENTRY_ENVIRONMENT = "production";
      delete process.env.APPLE_IAP_ALLOW_SANDBOX;
      mocks.verifyOuter.mockReturnValue({
        ok: true,
        payload: {
          notificationType: "SUBSCRIBED",
          notificationUUID: "uuid-sandbox",
          signedDate: Date.now(),
          data: {
            bundleId: APPLE_IAP_BUNDLE_ID,
            environment: "Sandbox",
            signedTransactionInfo: "t".repeat(64),
          },
        },
      });
      const res = await POST(makeReq());
      expect(res.status).toBe(400);
      expect(mocks.verifyInner).not.toHaveBeenCalled();
    } finally {
      if (prevEnv === undefined) delete process.env.SENTRY_ENVIRONMENT;
      else process.env.SENTRY_ENVIRONMENT = prevEnv;
      if (prevAllow === undefined) delete process.env.APPLE_IAP_ALLOW_SANDBOX;
      else process.env.APPLE_IAP_ALLOW_SANDBOX = prevAllow;
    }
  });
});
