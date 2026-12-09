import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withSessionDb } from "@/lib/db/sessionDb";
import type { StateBill } from "@/lib/db/types/stateBill";
import { finalizeStateBillEnactment } from "@/lib/turn/billLifecycle/regionalEngine";

vi.mock("@/lib/legislature/commands/applyEnactedBillEffects", () => ({
  applyEnactedBillEffects: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/budget/validation", () => ({
  validateStateBudgetImpact: vi.fn().mockResolvedValue({ allowed: true }),
}));

describe("regional bill party strength enactment", () => {
  it.each([true, false])("refunds only bills with content: %s", async (hasContent) => {
    const f = createTransactionalMemoryDb();
    const bill = {
      _id: new ObjectId(),
      stateId: "CA",
      countryId: "US",
      status: "enacted",
      title: "Bill",
      sponsorId: null,
      votesFor: 1,
      votesAgainst: 0,
      provisions: hasContent ? [{ type: "subsidy" }] : [],
      proposalPartyStrength: {
        statePartyOrgId: "CA_1",
        countryId: "US",
        stateId: "CA",
        partyId: "1",
        amount: 4,
      },
    } as unknown as StateBill;
    f.memory.seed("stateBills", [{ ...bill }]);
    f.memory.seed("statePartyOrg", [
      { _id: "CA_1", countryId: "US", stateId: "CA", partyId: "1", politicalStrength: 1 },
    ]);
    await withSessionDb(f.db, (db) =>
      finalizeStateBillEnactment(db, bill, 5, new Map([["CA_1", 30]]))
    );
    expect((await statePartyOrgCollection(f.db).findOne({ _id: "CA_1" }))?.politicalStrength).toBe(
      hasContent ? 5 : 1
    );
  });
  it("falls back to the indexed cap lookup if the preload missed an interleaved bill", async () => {
    const f = createTransactionalMemoryDb();
    const bill = {
      _id: new ObjectId(),
      stateId: "CA",
      countryId: "US",
      status: "enacted",
      title: "Bill",
      sponsorId: null,
      votesFor: 1,
      votesAgainst: 0,
      provisions: [{ type: "subsidy" }],
      proposalPartyStrength: {
        statePartyOrgId: "CA_1",
        countryId: "US",
        stateId: "CA",
        partyId: "1",
        amount: 4,
      },
    } as unknown as StateBill;
    f.memory.seed("stateBills", [{ ...bill }]);
    f.memory.seed("statePartyOrg", [
      { _id: "CA_1", countryId: "US", stateId: "CA", partyId: "1", politicalStrength: 6 },
    ]);
    await withSessionDb(f.db, (db) => finalizeStateBillEnactment(db, bill, 5, new Map()));
    expect((await statePartyOrgCollection(f.db).findOne({ _id: "CA_1" }))?.politicalStrength).toBe(
      7.5
    );
  });
  it("enacts when a merger removed the original paying party", async () => {
    const f = createTransactionalMemoryDb();
    const bill = {
      _id: new ObjectId(),
      stateId: "CA",
      countryId: "US",
      status: "enacted",
      title: "Bill",
      sponsorId: null,
      votesFor: 1,
      votesAgainst: 0,
      provisions: [{ type: "subsidy" }],
      proposalPartyStrength: {
        statePartyOrgId: "CA_1",
        countryId: "US",
        stateId: "CA",
        partyId: "1",
        amount: 4,
      },
    } as unknown as StateBill;
    f.memory.seed("stateBills", [{ ...bill }]);
    expect(
      await withSessionDb(f.db, (db) => finalizeStateBillEnactment(db, bill, 5, new Map()))
    ).toEqual({ enacted: true });
    expect(
      (await f.db.collection("stateBills").findOne({ _id: bill._id }))?.proposalPartyStrength
    ).toMatchObject({ refundDisposition: "pool_missing", refundCredited: 0 });
  });
});
