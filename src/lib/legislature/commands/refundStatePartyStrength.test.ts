import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { withSessionDb } from "@/lib/db/sessionDb";
import { loadStatePartyRefundCaps, refundStatePartyStrength } from "./refundStatePartyStrength";
import type { StateBill } from "@/lib/db/types/stateBill";

describe("state party bill refund", () => {
  it("returns only available headroom to the original pool once and records the actual credit", async () => {
    const f = createTransactionalMemoryDb();
    const id = new ObjectId();
    const payer = {
      statePartyOrgId: "CA_1",
      countryId: "US" as const,
      stateId: "CA",
      partyId: "1",
      amount: 6,
    };
    const bill = { _id: id, proposalPartyStrength: payer } as StateBill;
    f.memory.seed("stateBills", [{ ...bill }]);
    f.memory.seed("statePartyOrg", [
      { _id: "CA_1", countryId: "US", stateId: "CA", partyId: "1", politicalStrength: 29 },
    ]);
    await withSessionDb(f.db, (db) => refundStatePartyStrength(db, bill, 8, new Date(), 30));
    await withSessionDb(f.db, (db) => refundStatePartyStrength(db, bill, 8, new Date(), 30));
    expect((await statePartyOrgCollection(f.db).findOne({ _id: "CA_1" }))?.politicalStrength).toBe(
      30
    );
    expect(await f.db.collection("partyPoliticalStrengthLedger").countDocuments({})).toBe(1);
    expect(
      (await f.db.collection("stateBills").findOne({ _id: bill._id }))?.proposalPartyStrength
    ).toMatchObject({ refundDisposition: "credited", refundCredited: 1 });
    expect(await f.db.collection("partyStrengthPressure").countDocuments({})).toBe(0);
    expect(await f.db.collection("partyPoliticalStrengthLedger").findOne({})).toMatchObject({
      source: "refund",
      delta: 1,
      value: 30,
      stateId: "CA",
      partyId: "1",
    });
  });

  it("rolls back both marker and balance when the ledger write fails", async () => {
    const f = createTransactionalMemoryDb();
    const id = new ObjectId();
    const payer = {
      statePartyOrgId: "CA_1",
      countryId: "US" as const,
      stateId: "CA",
      partyId: "1",
      amount: 4,
    };
    const bill = { _id: id, proposalPartyStrength: payer } as StateBill;
    f.memory.seed("stateBills", [{ ...bill }]);
    f.memory.seed("statePartyOrg", [
      { _id: "CA_1", countryId: "US", stateId: "CA", partyId: "1", politicalStrength: 1 },
    ]);
    const crash = withInjectedCrash(f.memory, {
      collection: "partyPoliticalStrengthLedger",
      op: "insertOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(
      withSessionDb(crash.db, (db) => refundStatePartyStrength(db, bill, 8, new Date(), 30))
    ).rejects.toThrow();
    expect((await statePartyOrgCollection(f.db).findOne({ _id: "CA_1" }))?.politicalStrength).toBe(
      1
    );
    expect(
      (await f.db.collection("stateBills").findOne({ _id: id }))?.proposalPartyStrength.refunded
    ).toBeUndefined();
  });

  it("uses active player membership for the current state-party cap", async () => {
    const f = createTransactionalMemoryDb();
    const userId = new ObjectId();
    f.memory.seed("characters", [{ _id: new ObjectId(), userId, homeState: "CA", party: "1" }]);
    f.memory.seed("users", [{ _id: userId, lastActivity: new Date("2026-01-01T00:00:00.000Z") }]);
    const payers = [
      { statePartyOrgId: "CA_1", countryId: "US" as const, stateId: "CA", partyId: "1", amount: 4 },
      { statePartyOrgId: "CA_2", countryId: "US" as const, stateId: "CA", partyId: "2", amount: 4 },
    ];
    const caps = await loadStatePartyRefundCaps(f.db, payers, new Date("2026-01-02T00:00:00.000Z"));
    expect(caps.get("CA_1")).toBe(30);
    expect(caps.get("CA_2")).toBe(7.5);
  });
  it("does not use another country's same-state, same-party member for the cap", async () => {
    const f = createTransactionalMemoryDb();
    const userId = new ObjectId();
    f.memory.seed("characters", [
      { _id: new ObjectId(), userId, countryId: "DE", homeState: "CA", party: "1" },
    ]);
    f.memory.seed("users", [{ _id: userId, lastActivity: new Date("2026-01-01T00:00:00.000Z") }]);
    const payer = {
      statePartyOrgId: "CA_1",
      countryId: "US" as const,
      stateId: "CA",
      partyId: "1",
      amount: 4,
    };
    expect(
      (await loadStatePartyRefundCaps(f.db, [payer], new Date("2026-01-02T00:00:00.000Z"))).get(
        "CA_1"
      )
    ).toBe(7.5);
  });
  it("settles a missing original pool without redirecting the refund", async () => {
    const f = createTransactionalMemoryDb();
    const bill = {
      _id: new ObjectId(),
      proposalPartyStrength: {
        statePartyOrgId: "CA_1",
        countryId: "US",
        stateId: "CA",
        partyId: "1",
        amount: 4,
      },
    } as StateBill;
    f.memory.seed("stateBills", [{ ...bill }]);
    f.memory.seed("statePartyOrg", [
      { _id: "CA_2", countryId: "US", stateId: "CA", partyId: "2", politicalStrength: 3 },
    ]);
    await withSessionDb(f.db, (db) => refundStatePartyStrength(db, bill, 8, new Date()));
    await withSessionDb(f.db, (db) => refundStatePartyStrength(db, bill, 8, new Date()));
    expect(
      (await f.db.collection("stateBills").findOne({ _id: bill._id }))?.proposalPartyStrength
    ).toMatchObject({ refunded: true, refundDisposition: "pool_missing", refundCredited: 0 });
    expect((await statePartyOrgCollection(f.db).findOne({ _id: "CA_2" }))?.politicalStrength).toBe(
      3
    );
    expect(await f.db.collection("partyPoliticalStrengthLedger").countDocuments({})).toBe(0);
  });
  it("does not exceed the reduced cap when the party has no active player", async () => {
    const f = createTransactionalMemoryDb();
    const bill = {
      _id: new ObjectId(),
      proposalPartyStrength: {
        statePartyOrgId: "CA_1",
        countryId: "US",
        stateId: "CA",
        partyId: "1",
        amount: 4,
      },
    } as StateBill;
    f.memory.seed("stateBills", [{ ...bill }]);
    f.memory.seed("statePartyOrg", [
      { _id: "CA_1", countryId: "US", stateId: "CA", partyId: "1", politicalStrength: 6 },
    ]);
    await withSessionDb(f.db, (db) => refundStatePartyStrength(db, bill, 8, new Date()));
    expect((await statePartyOrgCollection(f.db).findOne({ _id: "CA_1" }))?.politicalStrength).toBe(
      7.5
    );
    expect(await f.db.collection("partyPoliticalStrengthLedger").findOne({})).toMatchObject({
      delta: 1.5,
    });
  });
});
