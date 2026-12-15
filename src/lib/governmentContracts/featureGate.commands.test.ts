import { beforeEach, describe, it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { AuthUserWithCharacter } from "@/lib/auth";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { publishTender, submitBid, awardTender, cancelTender } from "./commands";
import { acceptContractOffer } from "@/lib/extraction/commands/acceptContractOffer";
import type { GovernmentTender } from "./types";
import { GOVERNMENT_CONTRACTS_DISABLED_MESSAGE as message } from "./rules/featureGate";
vi.mock("@/lib/notifications", () => ({ createNotifications: vi.fn() }));
const government = { isAdmin: true, userId: new ObjectId().toHexString() } as AuthUserWithCharacter;
const owner = new ObjectId(),
  corporationId = new ObjectId();
const ceo = { userId: owner.toHexString() } as AuthUserWithCharacter;
const now = new Date("2026-10-30T12:00:00Z");
let db: ReturnType<typeof createTransactionalMemoryDb>["db"];
let memory: ReturnType<typeof createTransactionalMemoryDb>["memory"];
function tender(countryId: "US" | "UK" | "JP" = "US"): GovernmentTender {
  return {
    _id: new ObjectId().toHexString(),
    countryId,
    title: "Synthetic tender",
    description: "Synthetic test contract",
    terms: {
      type: "extraction",
      stateId: "TX",
      resource: "oil",
      share: 0.1,
      termTurns: 24,
      royaltyRatePerTurn: 0.01,
      minimumSigningFeeAnchor: 0,
    },
    issuerLevel: "national",
    publishedBy: government.userId,
    publishedTurn: 1,
    closesTurn: 10,
    awardDeadlineTurn: 34,
    status: "open",
    bids: {},
    revision: 0,
    contractId: new ObjectId().toHexString(),
    reservedAmount: 0,
    updatedAt: now,
  };
}
beforeEach(async () => {
  ({ db, memory } = createTransactionalMemoryDb());
  await db.collection("gameConfig").insertOne({
    _id: "default" as never,
    governmentContractsEnabled: false,
    contractIssuanceEnabled: true,
  });
});
describe("government contract server enforcement", () => {
  it("denies a non-issuer without writing the award lease", async () => {
    const t = tender();
    const tenders = memory.collection("governmentTenders");
    await tenders.insertOne({ ...t });
    const acquire = vi.spyOn(tenders, "findOneAndUpdate");
    const write = vi.spyOn(tenders, "updateOne");

    await expect(
      awardTender(db, t, corporationId.toHexString(), "Synthetic award reason", ceo, 11, now)
    ).rejects.toMatchObject({ message: "You cannot award this tender.", status: 403 });
    expect(acquire).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
  it("refuses an award before the window opens without writing the lease", async () => {
    const t = tender();
    const tenders = memory.collection("governmentTenders");
    await tenders.insertOne({ ...t });
    const acquire = vi.spyOn(tenders, "findOneAndUpdate");
    const write = vi.spyOn(tenders, "updateOne");

    await expect(
      awardTender(db, t, corporationId.toHexString(), "Synthetic award reason", government, 5, now)
    ).rejects.toMatchObject({ message: "The tender is not in its award window." });
    expect(acquire).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
  it("rechecks the issuer after acquiring the lease and releases it on refusal", async () => {
    const t = tender();
    t.terms = { type: "defence", component: "ground", grade: 0, lots: 1, maximumPricePerLot: 100 };
    const tenders = memory.collection("governmentTenders");
    await tenders.insertOne({ ...t });
    const official = {
      userId: new ObjectId().toHexString(),
      character: { _id: new ObjectId() },
    } as AuthUserWithCharacter;
    const cabinet = memory.collection("cabinetMembers");
    const seat = {
      countryId: "US",
      positionId: "secretary_of_defense",
      characterId: official.character!._id,
    };
    const authority = vi.spyOn(cabinet, "findOne").mockResolvedValueOnce(seat);
    const acquire = vi.spyOn(tenders, "findOneAndUpdate");

    await expect(
      awardTender(db, t, corporationId.toHexString(), "Synthetic award reason", official, 11, now)
    ).rejects.toMatchObject({ message: "You cannot award this tender.", status: 403 });
    expect(authority).toHaveBeenCalledTimes(2);
    expect(authority).toHaveBeenCalledBefore(acquire);
    const saved = await tenders.findOne({ _id: t._id });
    expect(saved).toMatchObject({ status: "open", awardLeaseRevision: 1 });
    expect(saved).not.toHaveProperty("awardLeaseKey");
    expect(saved).not.toHaveProperty("awardLeaseUntil");
  });
  it.each(["US", "UK", "JP"] as const)("blocks new activity in %s", async (countryId) => {
    const t = tender(countryId);
    for (const terms of [
      t.terms,
      {
        type: "defence" as const,
        component: "ground" as const,
        lots: 1,
        grade: 0,
        maximumPricePerLot: 100,
      },
    ]) {
      await expect(
        publishTender(
          db,
          countryId,
          { title: t.title, description: t.description, terms, biddingTurns: 6 },
          government,
          1,
          now
        )
      ).rejects.toMatchObject({ message, status: 503 });
    }
    await expect(
      submitBid(
        db,
        t,
        { corporationId: corporationId.toHexString(), amount: 100, expectedRevision: 0 },
        ceo,
        5,
        now
      )
    ).rejects.toMatchObject({ message, status: 503 });
    await db.collection("governmentTenders").insertOne(t as never);
    await expect(
      awardTender(db, t, corporationId.toHexString(), "Synthetic award reason", government, 11, now)
    ).rejects.toMatchObject({ message, status: 503 });
    expect(await db.collection("extractionContracts").countDocuments({})).toBe(0);
    expect(await db.collection("defenceContracts").countDocuments({})).toBe(0);
    expect(
      (await db.collection("governmentTenders").findOne({ _id: t._id as never }))?.status
    ).toBe("open");
  });
  it.each([false, true])(
    "resumes a disabled tender only if its concession is already active (%s)",
    async (alreadyActive) => {
      const t = tender(),
        id = corporationId.toHexString();
      t.status = "awarding";
      t.winningCorporationId = id;
      t.awardAttemptId = new ObjectId().toHexString();
      t.bids[id] = {
        corporationId: id,
        corporationName: "Synthetic supplier",
        userId: ceo.userId,
        amount: 100,
        submittedTurn: 2,
        revision: 1,
        withdrawn: false,
      };
      await db.collection("governmentTenders").insertOne(t as never);
      if (alreadyActive) {
        await db.collection("extractionContracts").insertOne({
          _id: new ObjectId(t.contractId),
          status: "active",
          signingFeeSettled: true,
          signingFeeAttemptKey: t.awardAttemptId,
        });
      }

      const award = awardTender(db, t, id, "Synthetic award reason", government, 35, now);
      if (alreadyActive) {
        await expect(award).resolves.toBe(t.contractId);
        expect(await memory.collection("governmentTenders").findOne({ _id: t._id })).toMatchObject({
          status: "awarded",
        });
      } else {
        await expect(award).rejects.toMatchObject({ message, status: 503 });
      }
      expect(await db.collection("extractionContracts").countDocuments({})).toBe(
        alreadyActive ? 1 : 0
      );
      expect(await db.collection("bankMoneyMoves").countDocuments({})).toBe(0);
    }
  );
  it("returns an already completed award without creating another contract while disabled", async () => {
    const t = tender(),
      id = corporationId.toHexString();
    t.status = "awarded";
    t.winningCorporationId = id;
    t.awardLeaseUntil = new Date(now.getTime() + 1_000);
    await db.collection("governmentTenders").insertOne(t as never);
    const acquire = vi.spyOn(memory.collection("governmentTenders"), "findOneAndUpdate");
    expect(await awardTender(db, t, id, "Synthetic award reason", government, 11, now)).toBe(
      t.contractId
    );
    expect(await db.collection("extractionContracts").countDocuments({})).toBe(0);
    expect(await db.collection("bankMoneyMoves").countDocuments({})).toBe(0);
    expect(acquire).not.toHaveBeenCalled();
  });
  it("allows an existing bid to be withdrawn while disabled", async () => {
    const t = tender(),
      id = corporationId.toHexString();
    t.bids[id] = {
      corporationId: id,
      corporationName: "Synthetic supplier",
      userId: ceo.userId,
      amount: 100,
      submittedTurn: 2,
      revision: 1,
      withdrawn: false,
    };
    await db.collection("governmentTenders").insertOne(t as never);
    await db
      .collection("corporations")
      .insertOne({ _id: corporationId, userId: owner, name: "Synthetic supplier" });
    await submitBid(
      db,
      t,
      { corporationId: id, amount: 100, expectedRevision: 1, withdraw: true },
      ceo,
      5,
      now
    );
    const saved = await db.collection("governmentTenders").findOne({ _id: t._id as never });
    expect(saved?.bids[id].withdrawn).toBe(true);
  });
  it("allows canceling a pending tender while disabled", async () => {
    const t = tender();
    await db.collection("governmentTenders").insertOne(t as never);
    await cancelTender(db, t, "Synthetic cancellation reason", government, 5);
    expect(
      (await db.collection("governmentTenders").findOne({ _id: t._id as never }))?.status
    ).toBe("canceled");
  });
  it("blocks accepting a legacy extraction offer before any payment", async () => {
    const offer = { _id: new ObjectId(), status: "offered" };
    const corp = { _id: corporationId };
    await db.collection("extractionContracts").insertOne(offer);
    await db.collection("corporations").insertOne(corp);
    const result = await acceptContractOffer(db, offer as never, corp as never, 5, now);
    expect(result).toEqual({ ok: false, status: 503, error: message });
    expect(await db.collection("bankMoneyMoves").countDocuments({})).toBe(0);
  });
});
