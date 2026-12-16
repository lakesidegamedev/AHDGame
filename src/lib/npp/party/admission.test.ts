import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withSessionDb } from "@/lib/db/sessionDb";
import { claimNppPartyAdmission } from "./admission";

describe("NPP party admission", () => {
  it("rejects stale party admissions after a concurrent party change", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const id = new ObjectId();
    memory.seed("npps", [{ _id: id, countryId: "US", party: "1", retiredAt: null }]);
    const switchParty = withSessionDb(db, async (tx) => {
      await tx
        .collection("npps")
        .updateOne(
          { _id: id, party: "1" },
          { $set: { party: "2" }, $inc: { partyAdmissionRevision: 1 } }
        );
    });
    const stale = withSessionDb(db, (tx) =>
      claimNppPartyAdmission(tx, { nppId: id, countryId: "US", partyId: "1" })
    );
    await switchParty;
    expect(await stale).toBe(false);
    expect(memory.collection("npps").docs[0]).toMatchObject({
      party: "2",
      partyAdmissionRevision: 1,
    });
  });

  it("admits an eligible same-party NPP and rejects another caucus", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const id = new ObjectId();
    const existing = new ObjectId();
    memory.seed("npps", [{ _id: id, party: "1", retiredAt: null, factionId: existing }]);
    expect(
      await withSessionDb(db, (tx) =>
        claimNppPartyAdmission(tx, {
          nppId: id,
          countryId: "US",
          partyId: "1",
          caucusId: new ObjectId(),
        })
      )
    ).toBe(false);
    expect(
      await withSessionDb(db, (tx) =>
        claimNppPartyAdmission(tx, { nppId: id, countryId: "US", partyId: "1", caucusId: existing })
      )
    ).toBe(true);
  });
});
