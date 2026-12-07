import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import type { Bill } from "@/lib/db/types/legislation";
import { buildBillDisplays } from "@/lib/api/commands/congress/bills/billDisplays";

describe("buildBillDisplays — voteShiftPreview", () => {
  const viewerId = new ObjectId();
  const bill = {
    _id: new ObjectId(),
    countryId: "US",
    title: "Public Works Act",
    summary: "Spend",
    status: "active",
    originChamber: "house",
    currentChamber: "house",
    sponsorId: new ObjectId(),
    sponsorName: "Jo",
    sponsorParty: "1",
    category: "economic",
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    votes: {},
    provisions: [{ legislationTypeId: "lt-1", effectDirection: -1, economic: -3 }],
    proposedAt: new Date("2026-08-10T00:00:00Z"),
  } as unknown as Bill;

  it("carries a preview for a House member viewing an active House bill", () => {
    const [row] = buildBillDisplays([bill], {
      partyMap: new Map(),
      legislationTypeMap: new Map(),
      myVoteMap: new Map(),
      myCharacterId: viewerId.toString(),
      myChamber: "house",
      myPolicies: { economic: 1, social: 0 },
    });
    expect(row!.canVoteOrigin).toBe(true);
    expect(row!.voteShiftPreview).toEqual({
      current: { economic: 1, social: 0 },
      aye: { economic: -0.25, social: 0 },
      nay: { economic: 0.25, social: 0 },
    });
  });

  it("treats a whip-imposed vote on an unvoted member as no prior vote", () => {
    const whipped = {
      ...bill,
      votes: { [viewerId.toString()]: "for" },
      whippedFromVote: { [viewerId.toString()]: "unvoted" },
    } as unknown as Bill;
    const [row] = buildBillDisplays([whipped], {
      partyMap: new Map(),
      legislationTypeMap: new Map(),
      myVoteMap: new Map(),
      myCharacterId: viewerId.toString(),
      myChamber: "house",
      myPolicies: { economic: 1, social: 0 },
    });
    expect(row!.voteShiftPreview).toEqual({
      current: { economic: 1, social: 0 },
      aye: { economic: -0.25, social: 0 },
      nay: { economic: 0.25, social: 0 },
    });
  });

  it("carries no preview for a senator who cannot vote on a House-stage bill", () => {
    const [row] = buildBillDisplays([bill], {
      partyMap: new Map(),
      legislationTypeMap: new Map(),
      myVoteMap: new Map(),
      myCharacterId: viewerId.toString(),
      myChamber: "senate",
      myPolicies: { economic: 1, social: 0 },
    });
    expect(row!.canVoteOrigin).toBe(false);
    expect(row!.voteShiftPreview ?? null).toBeNull();
  });

  it("presents a veto override as a fresh chamber-specific ballot", () => {
    const vetoed = {
      ...bill,
      status: "veto_override",
      currentChamber: "senate",
      votesFor: 220,
      votesAgainst: 180,
      otherChamberVotesFor: 70,
      otherChamberVotesAgainst: 30,
      vetoOverrideVotes: {},
      overrideVotingStartedAt: new Date("2026-08-12T00:00:00Z"),
      overrideVotingEndsAt: new Date("2026-08-13T00:00:00Z"),
      overrideVotingEndsOnTurn: 300,
    } as unknown as Bill;

    const [row] = buildBillDisplays([vetoed], {
      partyMap: new Map(),
      legislationTypeMap: new Map(),
      myVoteMap: new Map([[vetoed._id.toString(), { origin: "for", other: "against" }]]),
      myCharacterId: viewerId.toString(),
      myChamber: "house",
      viewedChamber: "house",
      overrideDisplayByBill: new Map([
        [
          vetoed._id.toString(),
          {
            house: { for: 0, against: 0, seats: 435 },
            senate: { for: 0, against: 0, seats: 100 },
          },
        ],
      ]),
      myPolicies: { economic: 1, social: 0 },
    });

    expect(row).toMatchObject({
      overrideChamber: "house",
      overrideVotesFor: 0,
      overrideVotesAgainst: 0,
      overrideSeats: 435,
      myOverrideVote: null,
      canVetoOverride: true,
    });
    expect(row!.voteShiftPreview ?? null).toBeNull();
  });
});
