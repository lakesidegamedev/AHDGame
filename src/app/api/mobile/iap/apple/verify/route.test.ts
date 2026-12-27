import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { appleAppAccountTokenForUserId } from "@/lib/appleIap";

const mocks = vi.hoisted(() => ({
  requireBasicAuth: vi.fn(),
  getDb: vi.fn(),
  verifyTx: vi.fn(),
  applyPatreonStatus: vi.fn(),
  findOne: vi.fn(),
  updateOne: vi.fn(),
}));

vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: mocks.requireBasicAuth }));
vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/appleIap", async (orig) => {
  const mod = await orig<typeof import("@/lib/appleIap")>();
  return { ...mod, verifyAppleSignedTransaction: mocks.verifyTx };
});
vi.mock("@/lib/patreon/service", () => ({ applyPatreonStatus: mocks.applyPatreonStatus }));
vi.mock("@/lib/db/repositories/users", () => ({
  usersCollection: () => ({ findOne: mocks.findOne, updateOne: mocks.updateOne }),
}));

import { GET, POST } from "./route";

const USER_ID = new ObjectId("507f1f77bcf86cd799439011");

describe("POST /api/mobile/iap/apple/verify", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDb.mockResolvedValue({});
    mocks.requireBasicAuth.mockResolvedValue({ ok: true, user: { userId: USER_ID.toHexString() } });
    mocks.updateOne.mockResolvedValue({ modifiedCount: 1 });
  });

  it("refuses transactions whose appAccountToken belongs to a different account", async () => {
    mocks.verifyTx.mockReturnValue({
      ok: true,
      transaction: {
        tier: "supporter-plus",
        productId: "net.lakesidegames.ahdclient.supporter_plus.monthly",
        transactionId: "t1",
        originalTransactionId: "orig1",
        appAccountToken: appleAppAccountTokenForUserId("507f1f77bcf86cd799439099"),
        expiresAt: new Date(Date.now() + 86_400_000),
        signedDate: new Date(),
        environment: "Production",
        revoked: false,
      },
    });
    const req = new Request("http://localhost/api/mobile/iap/apple/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signedTransaction: "x".repeat(64) }),
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
    expect(mocks.applyPatreonStatus).not.toHaveBeenCalled();
  });

  it("refuses transactions already owned by another account", async () => {
    mocks.verifyTx.mockReturnValue({
      ok: true,
      transaction: {
        tier: "supporter",
        productId: "net.lakesidegames.ahdclient.supporter.monthly",
        transactionId: "t2",
        originalTransactionId: "orig2",
        appAccountToken: null,
        expiresAt: new Date(Date.now() + 86_400_000),
        signedDate: new Date(),
        environment: "Production",
        revoked: false,
      },
    });
    mocks.findOne
      .mockResolvedValueOnce({ _id: USER_ID, supporterProvider: null })
      .mockResolvedValueOnce({ _id: new ObjectId("507f1f77bcf86cd799439022") });
    const req = new Request("http://localhost/api/mobile/iap/apple/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signedTransaction: "y".repeat(64) }),
    });
    const res = await POST(req);
    expect(res.status).toBe(409);
    expect(mocks.applyPatreonStatus).not.toHaveBeenCalled();
  });

  it("does not clobber a Patreon grant when verifying an expired Apple transaction", async () => {
    mocks.verifyTx.mockReturnValue({
      ok: true,
      transaction: {
        tier: "supporter",
        productId: "net.lakesidegames.ahdclient.supporter.monthly",
        transactionId: "t3",
        originalTransactionId: "orig3",
        appAccountToken: appleAppAccountTokenForUserId(USER_ID.toHexString()),
        expiresAt: new Date(Date.now() - 86_400_000),
        signedDate: new Date(),
        environment: "Production",
        revoked: false,
      },
    });
    mocks.findOne
      .mockResolvedValueOnce({ _id: USER_ID, supporterProvider: "patreon" })
      .mockResolvedValueOnce(null);
    const req = new Request("http://localhost/api/mobile/iap/apple/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signedTransaction: "z".repeat(64) }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mocks.updateOne).not.toHaveBeenCalled();
  });

  it("stores exact Apple expiry without adding an extra 30-day grace period", async () => {
    const expiry = new Date(Date.now() + 30 * 86_400_000);
    mocks.verifyTx.mockReturnValue({
      ok: true,
      transaction: {
        tier: "supporter-plus",
        productId: "net.lakesidegames.ahdclient.supporter_plus.monthly",
        transactionId: "t4",
        originalTransactionId: "orig4",
        appAccountToken: appleAppAccountTokenForUserId(USER_ID.toHexString()),
        expiresAt: expiry,
        signedDate: new Date(),
        environment: "Production",
        revoked: false,
      },
    });
    mocks.findOne.mockResolvedValueOnce({ _id: USER_ID }).mockResolvedValueOnce(null);
    const req = new Request("http://localhost/api/mobile/iap/apple/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signedTransaction: "a".repeat(64) }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mocks.applyPatreonStatus).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ tier: "supporter-plus", expiresAt: expiry, provider: "apple" })
    );
  });

  it("returns the deterministic account token from GET", async () => {
    mocks.findOne.mockResolvedValueOnce({
      _id: USER_ID,
      patreonTier: null,
      patreonExpiresAt: null,
      supporterProvider: null,
    });
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.appAccountToken).toBe(appleAppAccountTokenForUserId(USER_ID.toHexString()));
  });

  it("does not write appleAppAccountToken on GET in read-only preview sessions", async () => {
    mocks.requireBasicAuth.mockResolvedValueOnce({
      ok: true,
      user: { userId: USER_ID.toHexString(), readOnlyPreview: true },
    });
    mocks.findOne.mockResolvedValueOnce({
      _id: USER_ID,
      patreonTier: null,
      patreonExpiresAt: null,
      supporterProvider: null,
      appleAppAccountToken: undefined,
    });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(mocks.updateOne).not.toHaveBeenCalled();
  });

  it("rejects Sandbox transactions in production on POST", async () => {
    const prevEnv = process.env.SENTRY_ENVIRONMENT;
    const prevAllow = process.env.APPLE_IAP_ALLOW_SANDBOX;
    try {
      process.env.SENTRY_ENVIRONMENT = "production";
      delete process.env.APPLE_IAP_ALLOW_SANDBOX;
      mocks.verifyTx.mockReturnValue({
        ok: true,
        transaction: {
          tier: "supporter-plus-plus",
          productId: "net.lakesidegames.ahdclient.champion.monthly",
          transactionId: "t5",
          originalTransactionId: "orig5",
          appAccountToken: appleAppAccountTokenForUserId(USER_ID.toHexString()),
          expiresAt: new Date(Date.now() + 86_400_000),
          signedDate: new Date(),
          environment: "Sandbox",
          revoked: false,
        },
      });
      const req = new Request("http://localhost/api/mobile/iap/apple/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ signedTransaction: "b".repeat(64) }),
      });
      const res = await POST(req);
      expect(res.status).toBe(400);
      expect(mocks.applyPatreonStatus).not.toHaveBeenCalled();
    } finally {
      if (prevEnv === undefined) delete process.env.SENTRY_ENVIRONMENT;
      else process.env.SENTRY_ENVIRONMENT = prevEnv;
      if (prevAllow === undefined) delete process.env.APPLE_IAP_ALLOW_SANDBOX;
      else process.env.APPLE_IAP_ALLOW_SANDBOX = prevAllow;
    }
  });
});
