import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import type { Bill } from "@/lib/db/types/legislation";
import type { StateBill } from "@/lib/db/types/stateBill";
import { createMockDb } from "@/lib/test-utils/mockDb";
import {
  openPresidentialRatification,
  recordPresidentialRatificationVote,
} from "./usPresidentialRatification";

vi.mock("@/lib/countries/us/politicalHome", () => ({
  loadUsPoliticalStateIds: vi.fn().mockResolvedValue({
    politicalIds: new Set(["CA", "NY", "PA", "RI"]),
  }),
}));

describe("presidential ratification", () => {
  const now = new Date("2040-01-01T00:00:00Z");
  const proposalId = new ObjectId();
  const proposal = {
    _id: proposalId,
    title: "National Popular Vote Amendment",
    summary: "Elect the presidential ticket with the most votes nationwide.",
    countryId: "US",
    status: "active_other",
    usPresidentialAmendment: { method: "national_plurality" },
  } as Bill;

  it("opens one ordinary state legislature ballot per eligible state", async () => {
    const db = createMockDb();
    db.collection("bills");
    db.collection("stateBills");
    db.collectionMocks.bills.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const filter = { _id: proposalId, status: "active_other" } as const;

    await expect(
      openPresidentialRatification(db as unknown as Db, proposal, filter, {}, 100, now)
    ).resolves.toBe(true);

    const [stateBills] = db.collectionMocks.stateBills.insertMany.mock.calls[0];
    expect(stateBills.map((bill: StateBill) => bill.stateId)).toEqual(["CA", "NY", "PA", "RI"]);
    for (const bill of stateBills) {
      expect(bill).toMatchObject({
        countryId: "US",
        status: "active",
        usPresidentialAmendmentId: proposalId,
        votingEndsOnTurn: 124,
      });
    }
  });

  it("changes the effective method after the threshold and leaves finished proposals alone", async () => {
    const db = createMockDb();
    db.collection("bills");
    db.collection("gameState");
    db.collectionMocks.bills.findOneAndUpdate.mockResolvedValueOnce({
      ...proposal,
      status: "ratifying",
      usPresidentialAmendment: {
        method: "national_plurality",
        ratification: {
          stateIds: ["CA", "NY", "PA", "RI"],
          votes: { CA: "approved", NY: "approved", PA: "approved" },
        },
      },
    });
    const ballot = { stateId: "PA", usPresidentialAmendmentId: proposalId } as StateBill;
    await recordPresidentialRatificationVote(db as unknown as Db, ballot, "approved", 124, now);
    await recordPresidentialRatificationVote(db as unknown as Db, ballot, "approved", 125, now);

    expect(db.collectionMocks.gameState.updateOne).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.gameState.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: "current", $or: expect.any(Array) }),
      {
        $set: {
          usPresidentialAmendment: {
            proposalId: proposalId.toString(),
            method: "national_plurality",
            ratifiedTurn: 124,
          },
        },
      }
    );
    expect(db.collectionMocks.bills.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        "usPresidentialAmendment.ratification.votes.PA": { $exists: false },
      }),
      expect.any(Object),
      { returnDocument: "after" }
    );
  });
});
