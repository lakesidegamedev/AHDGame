import { partyStrengthPressureCollection } from "@/lib/db/repositories/partyStrengthPressure";
import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { proposeStateBill } from "./proposeStateBill";

const sponsor = vi.hoisted(() => ({ id: "000000000000000000000123", influenceCount: 1 }));
vi.mock("../queries/partyNppProposalAccess", () => ({
  resolvePartyNppProposalAccess: async () => ({
    authorized: true,
    stateChair: true,
    npp: { _id: new ObjectId(sponsor.id), name: "Legislator", party: "1" },
  }),
}));
vi.mock("@/lib/gameState", () => ({
  getGameState: async () => ({ currentTurn: 5 }),
  getGameStateCore: async () => ({ currentTurn: 5 }),
}));
vi.mock("@/lib/countryState", () => ({
  getCountryState: async () => ({ governmentType: "democracy" }),
}));
vi.mock("./validateStateBillProvisions", () => ({
  validateStateBillProvisions: async () => ({
    ok: true,
    provisions: [],
    influenceProvisionCount: sponsor.influenceCount,
  }),
}));

describe("state party bill payment", () => {
  it("rolls back strength, pressure and ledger after a failed insert and charges one parallel winner", async () => {
    sponsor.influenceCount = 1;
    const f = createTransactionalMemoryDb();
    const characterId = new ObjectId();
    const character = {
      _id: characterId,
      name: "Chair",
      countryId: "US",
      party: "1",
      actions: 0,
      nationalInfluence: 10,
    };
    const auth = { userId: new ObjectId().toString(), isAdmin: false, character };
    f.memory.seed("characters", [character]);
    f.memory.seed("statePartyOrg", [
      {
        _id: "CA_1",
        countryId: "US",
        stateId: "CA",
        partyId: "1",
        chairId: characterId,
        politicalStrength: 20,
      },
    ]);
    const run = (db = f.db) =>
      proposeStateBill(db, "US", "CA", auth as Parameters<typeof proposeStateBill>[3], {
        title: "Bill",
        summary: "Summary",
        proposeViaPartyNpp: true,
        expectStatePartyStrength: true,
      });
    await f.db
      .collection("statePartyOrg")
      .updateOne({ chairId: characterId }, { $set: { chairId: new ObjectId() } });
    expect((await run()).status).toBe(409);
    expect(await f.db.collection("stateBills").countDocuments({})).toBe(0);
    await f.db
      .collection("statePartyOrg")
      .updateOne(
        { countryId: "US", stateId: "CA", partyId: "1" },
        { $set: { chairId: characterId } }
      );
    const crash = withInjectedCrash(f.memory, {
      collection: "stateBills",
      op: "insertOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(run(crash.db)).rejects.toThrow();
    expect(
      (await f.db.collection("statePartyOrg").findOne({ chairId: characterId }))?.politicalStrength
    ).toBe(20);
    expect(await f.db.collection("partyPoliticalStrengthLedger").countDocuments({})).toBe(0);
    expect(await f.db.collection("partyStrengthPressure").countDocuments({})).toBe(0);
    expect(
      (await f.db.collection("characters").findOne({ _id: characterId }))?.nationalInfluence
    ).toBe(10);
    f.memory.seed("partyStrengthPressure", [
      { _id: "US_1_CA", countryId: "US", partyId: "1", stateId: "CA", value: 2 },
    ]);
    const results = await Promise.all([run(), run()]);
    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(
      (await f.db.collection("statePartyOrg").findOne({ chairId: characterId }))?.politicalStrength
    ).toBe(14);
    expect(await f.db.collection("partyPoliticalStrengthLedger").countDocuments({})).toBe(1);
    expect(await f.db.collection("partyPoliticalStrengthLedger").findOne({})).toMatchObject({
      partyId: "1",
      stateId: "CA",
      action: "propose-state-bill-npp",
      delta: -6,
    });
    expect((await partyStrengthPressureCollection(f.db).findOne({ _id: "US_1_CA" }))?.value).toBe(
      3
    );
    expect((await f.db.collection("characters").findOne({ _id: characterId }))?.actions).toBe(0);
    expect(
      (await f.db.collection("characters").findOne({ _id: characterId }))?.nationalInfluence
    ).toBe(5);
  });
  it("serializes an ordinary bill with a zero-NPI party bill from the same character", async () => {
    sponsor.influenceCount = 0;
    const f = createTransactionalMemoryDb();
    const characterId = new ObjectId();
    const character = {
      _id: characterId,
      name: "Chair",
      countryId: "US",
      party: "1",
      actions: 20,
      nationalInfluence: 0,
    };
    const auth = { userId: new ObjectId().toString(), isAdmin: false, character };
    f.memory.seed("characters", [character]);
    f.memory.seed("statePartyOrg", [
      {
        _id: "CA_1",
        countryId: "US",
        stateId: "CA",
        partyId: "1",
        chairId: characterId,
        politicalStrength: 20,
      },
    ]);
    f.memory.seed("electedOfficials", [
      { _id: new ObjectId(), countryId: "US", state: "CA", officeType: "stateSenate", characterId },
    ]);
    const input = { title: "Bill", summary: "Summary" };
    expect(
      (
        await proposeStateBill(
          f.db,
          "US",
          "CA",
          auth as Parameters<typeof proposeStateBill>[3],
          input
        )
      ).status
    ).toBe(200);
    await f.db.collection("stateBills").deleteMany({});
    await f.db.collection("characters").updateOne({ _id: characterId }, { $set: { actions: 20 } });
    const results = await Promise.all([
      proposeStateBill(f.db, "US", "CA", auth as Parameters<typeof proposeStateBill>[3], input),
      proposeStateBill(f.db, "US", "CA", auth as Parameters<typeof proposeStateBill>[3], {
        ...input,
        proposeViaPartyNpp: true,
        expectStatePartyStrength: true,
      }),
    ]);
    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(await f.db.collection("stateBills").countDocuments({})).toBe(1);
  });
});
