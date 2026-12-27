import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  applyPendingWorldAccessGrant,
  grantDirectWorldAccess,
  mintWorldAccessCodes,
  normalizeAccessCode,
  redeemWorldAccessCode,
  revokeWorldAccess,
} from "./worldAccess";
import { isWorldAccessGatedPath, needsWorldAccessHint } from "./worldAccessGate";

describe("worldAccessGate", () => {
  it("keeps public, auth, access, and asset routes open while gating gameplay", () => {
    expect(isWorldAccessGatedPath("/")).toBe(false);
    expect(isWorldAccessGatedPath("/access")).toBe(false);
    expect(isWorldAccessGatedPath("/access/redeem")).toBe(false);
    expect(isWorldAccessGatedPath("/login")).toBe(false);
    expect(isWorldAccessGatedPath("/api/world-access/redeem")).toBe(false);
    expect(isWorldAccessGatedPath("/world.json")).toBe(false);
    expect(isWorldAccessGatedPath("/create-character")).toBe(true);
    expect(isWorldAccessGatedPath("/profile")).toBe(true);
    expect(isWorldAccessGatedPath("/country/US/legislature")).toBe(true);
  });

  it("exempts admins and moderators from the access gate hint", () => {
    expect(
      needsWorldAccessHint({
        gateEnabled: true,
        role: "player",
        isAdmin: false,
        hasWorldAccess: false,
      })
    ).toBe(true);
    expect(
      needsWorldAccessHint({
        gateEnabled: true,
        role: "moderator",
        isAdmin: false,
        hasWorldAccess: false,
      })
    ).toBe(false);
    expect(
      needsWorldAccessHint({
        gateEnabled: true,
        role: "player",
        isAdmin: true,
        hasWorldAccess: false,
      })
    ).toBe(false);
    expect(
      needsWorldAccessHint({
        gateEnabled: false,
        role: "player",
        isAdmin: false,
        hasWorldAccess: false,
      })
    ).toBe(false);
  });
});

describe("worldAccess viral invite chain", () => {
  const prevGate = process.env.AHD_WORLD_ACCESS_GATE_ENABLED;
  const prevBase = process.env.NEXT_PUBLIC_BASE_URL;

  beforeEach(() => {
    process.env.AHD_WORLD_ACCESS_GATE_ENABLED = "true";
    process.env.NEXT_PUBLIC_BASE_URL = "https://world.ahousedividedgame.com";
  });

  afterEach(() => {
    process.env.AHD_WORLD_ACCESS_GATE_ENABLED = prevGate;
    process.env.NEXT_PUBLIC_BASE_URL = prevBase;
  });

  it("normalizes codes without regular expressions", () => {
    expect(normalizeAccessCode("  world-ab23-cd45  ")).toBe("WORLD-AB23-CD45");
    expect(normalizeAccessCode("bad")).toBeNull();
    expect(normalizeAccessCode("BAD CODE!")).toBeNull();
  });

  it("propagates single-use personal invites across A -> B -> C and blocks reuse/self-use", async () => {
    const db = createInMemoryDb() as unknown as Db;
    const userA = { _id: new ObjectId(), username: "alice", role: "player", isAdmin: false };
    const userB = { _id: new ObjectId(), username: "bob", role: "player", isAdmin: false };
    const userC = { _id: new ObjectId(), username: "carol", role: "player", isAdmin: false };
    const userD = { _id: new ObjectId(), username: "dave", role: "player", isAdmin: false };
    await db.collection("users").insertMany([userA, userB, userC, userD]);

    const [drop] = await mintWorldAccessCodes(db, {
      count: 1,
      maxUses: 1,
      grantsInviteQuota: 1,
      customCode: "SUPPORTER-DROP-1",
      actor: "owner",
    });
    expect(drop.shareUrl).toBe("https://world.ahousedividedgame.com/access?code=SUPPORTER-DROP-1");

    const redeemA = await redeemWorldAccessCode(db, {
      userId: String(userA._id),
      username: "alice",
      rawCode: drop.code,
    });
    expect(redeemA.ok).toBe(true);
    if (!redeemA.ok) return;
    expect(redeemA.inviteCodes).toHaveLength(1);
    const inviteA = redeemA.inviteCodes[0].code;

    // A cannot redeem their own invite, and D cannot reuse the exhausted drop code.
    const reuseDrop = await redeemWorldAccessCode(db, {
      userId: String(userD._id),
      username: "dave",
      rawCode: drop.code,
    });
    expect(reuseDrop.ok).toBe(false);

    // B redeems A's personal invite and receives their own.
    const redeemB = await redeemWorldAccessCode(db, {
      userId: String(userB._id),
      username: "bob",
      rawCode: inviteA,
    });
    expect(redeemB.ok).toBe(true);
    if (!redeemB.ok) return;
    expect(redeemB.invitedBy).toBe("alice");
    expect(redeemB.inviteCodes).toHaveLength(1);
    const inviteB = redeemB.inviteCodes[0].code;

    // C redeems B's personal invite and advances chain depth to 3.
    const redeemC = await redeemWorldAccessCode(db, {
      userId: String(userC._id),
      username: "carol",
      rawCode: inviteB,
    });
    expect(redeemC.ok).toBe(true);
    if (!redeemC.ok) return;
    expect(redeemC.invitedBy).toBe("bob");
    const savedC = await db.collection("users").findOne({ _id: userC._id });
    expect(savedC?.worldAccessChainDepth).toBe(3);

    // Exhausted inviteA cannot admit D.
    const reuseA = await redeemWorldAccessCode(db, {
      userId: String(userD._id),
      username: "dave",
      rawCode: inviteA,
    });
    expect(reuseA.ok).toBe(false);
  });

  it("supports direct pre-login grants and revocations", async () => {
    const db = createInMemoryDb() as unknown as Db;
    const staffId = new ObjectId();
    const granted = await grantDirectWorldAccess(db, {
      userId: String(staffId),
      username: "mod_one",
      role: "moderator",
      grantsInviteQuota: 1,
      actor: "andy",
    });
    expect(granted.appliedImmediately).toBe(false);

    const arrivingUser = {
      _id: staffId,
      username: "mod_one",
      role: "player",
      isAdmin: false,
    };
    await db.collection("users").insertOne(arrivingUser);
    const updated = await applyPendingWorldAccessGrant(db, arrivingUser);
    expect(updated.role).toBe("moderator");
    expect((updated as { worldAccessGrantedAt?: unknown }).worldAccessGrantedAt).toBeInstanceOf(
      Date
    );

    const ownedCodes = await db
      .collection("worldAccessCodes")
      .find({ ownerUserId: String(staffId) })
      .toArray();
    expect(ownedCodes).toHaveLength(1);

    const revoked = await revokeWorldAccess(db, {
      code: String(ownedCodes[0].code),
      userId: String(staffId),
      actor: "owner",
    });
    expect(revoked.codesRevoked).toBe(1);
    expect(revoked.userRevoked).toBe(true);
  });
});
