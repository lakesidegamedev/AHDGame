import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

vi.mock("@/lib/pacs/pricing", () => ({
  loadPacPriceContext: vi.fn(async () => ({
    rates: { USD: 1 },
    preset: "2019-default",
    priceLevel: 1,
  })),
  pacLocalPerAnchor: vi.fn(() => 1),
}));

import { getPoliticalGroupDetail, listPoliticalGroupCards } from "./queries";

describe("PAC queries", () => {
  it("filters out foreign corporations, exposes viewer votes and sway offers, and reconciles voting shares", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const otherGroupId = new ObjectId();
    const viewerId = new ObjectId();
    const otherMemberId = new ObjectId();
    const domesticCorpId = new ObjectId();
    const foreignCorpId = new ObjectId();
    const billId = new ObjectId();

    memory.seed("gameState", [{ _id: "current", currentTurn: 42 }]);
    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "player:detail-test",
        name: "Detail PAC",
        countryId: "US",
        kind: "player",
        policyArea: "business",
        headCharacterId: otherMemberId,
        treasury: 10000,
        actionBudget: 25,
        disbursementPct: 0.2,
        scrutiny: 10,
        restrictedUntilTurn: null,
        unallocatedReceipts: 2000,
        raceSpend: { race1: 600 },
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: otherGroupId,
        sourceKey: "player:other-group",
        name: "Other PAC",
        countryId: "US",
        kind: "player",
        policyArea: "energy",
        treasury: 0,
        actionBudget: 10,
        disbursementPct: 0,
        scrutiny: 0,
        restrictedUntilTurn: null,
        unallocatedReceipts: 0,
        raceSpend: {},
        createdAt: now,
        updatedAt: now,
      },
    ]);
    memory.seed("characters", [
      { _id: viewerId, name: "Viewer", countryId: "US" },
      { _id: otherMemberId, name: "Leader", countryId: "US" },
    ]);
    memory.seed("politicalGroupMemberships", [
      {
        _id: new ObjectId(),
        groupId: otherGroupId,
        countryId: "US",
        characterId: viewerId,
        characterName: "Viewer",
        joinedTurn: 10,
        joinedAt: now,
      },
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        characterId: otherMemberId,
        characterName: "Leader",
        joinedTurn: 5,
        joinedAt: now,
      },
    ]);
    memory.seed("corporations", [
      {
        _id: domesticCorpId,
        name: "Domestic Corp",
        countryId: "US",
        ceoId: viewerId,
        ceoType: "character",
        liquidCapital: 100000,
      },
      {
        _id: foreignCorpId,
        name: "UK Foreign Corp",
        countryId: "UK",
        ceoId: viewerId,
        ceoType: "character",
        liquidCapital: 250000,
      },
    ]);
    memory.seed("politicalGroupContributions", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        contributorKind: "corporation",
        contributorId: domesticCorpId,
        contributorName: "Domestic Corp",
        totalContributed: 3000,
        lastContributionTurn: 40,
        lastContributionAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        contributorKind: "character",
        contributorId: otherMemberId,
        contributorName: "Leader",
        totalContributed: 7000,
        lastContributionTurn: 41,
        lastContributionAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    memory.seed("politicalGroupHeadVotes", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        voterKind: "corporation",
        voterId: domesticCorpId,
        candidateCharacterId: otherMemberId,
        updatedTurn: 41,
        updatedAt: now,
      },
    ]);
    memory.seed("bills", [{ _id: billId, title: "Freight Act", status: "active" }]);
    memory.seed("billSwayOffers", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        billId,
        targetKind: "character",
        targetId: otherMemberId,
        targetName: "Leader",
        direction: "for",
        mode: "conditional",
        amount: 2500,
        anchorAmount: 2500,
        force: 2.5,
        status: "pending",
        createdByCharacterId: otherMemberId,
        createdTurn: 42,
        acceptedTurn: null,
        resolvedTurn: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const detail = await getPoliticalGroupDetail(memory as unknown as Db, groupId, viewerId);
    expect(detail.viewer?.corporations.map((c) => c.name)).toEqual(["Domestic Corp"]);
    expect(detail.viewer?.isMember).toBe(false);
    expect(detail.viewer?.memberOfOtherGroup).toEqual({
      id: otherGroupId.toString(),
      name: "Other PAC",
    });
    expect(detail.viewer?.headVotes).toEqual({
      [`corp:${domesticCorpId.toString()}`]: otherMemberId.toString(),
    });
    expect(detail.group.raceSpend).toEqual({ race1: 600 });
    expect(detail.rules.corpTargetMax).toBe(5000);
    expect(detail.rules.actionBudgetCap).toBe(50);
    expect(detail.swayOffers).toHaveLength(1);
    expect(detail.swayOffers[0].billTitle).toBe("Freight Act");

    const sumAmounts = detail.contributions.reduce((sum, entry) => sum + entry.amount, 0);
    const sumShares = detail.contributions.reduce((sum, entry) => sum + entry.share, 0);
    expect(sumAmounts).toBe(detail.headVotes.totalVotingPower);
    expect(sumShares).toBeCloseTo(1, 6);
  });

  it("syncs stale sponsored party PAC head when loading group detail directly", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const oldChairId = new ObjectId();
    const newChairId = new ObjectId();

    memory.seed("gameState", [{ _id: "current", currentTurn: 42 }]);
    memory.seed("politicalParties", [
      {
        _id: new ObjectId(),
        countryId: "US",
        sequentialId: 2,
        name: "Democratic Party",
        chairId: newChairId,
      },
    ]);
    memory.seed("characters", [{ _id: newChairId, name: "New Chair", countryId: "US" }]);
    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "party:us:2",
        name: "Democratic Party PAC",
        countryId: "US",
        kind: "party",
        policyArea: "party",
        sponsorPartyId: "2",
        headCharacterId: oldChairId,
        treasury: 0,
        actionBudget: 10,
        disbursementPct: 0,
        scrutiny: 0,
        restrictedUntilTurn: null,
        unallocatedReceipts: 0,
        raceSpend: {},
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const detail = await getPoliticalGroupDetail(memory as unknown as Db, groupId, newChairId);
    expect(detail.group.headCharacterId).toBe(newChairId.toString());
    expect(detail.group.headName).toBe("New Chair");
    expect(detail.viewer?.isHead).toBe(true);
  });

  it("summarizes money raised, recipients, and real established logos across cards and detail", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const corpId = new ObjectId();
    const candId = new ObjectId();
    const legId = new ObjectId();
    const billId = new ObjectId();

    memory.seed("gameState", [{ _id: "current", currentTurn: 50 }]);
    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "established:us:liberty-firearms-association",
        name: "National Rifle Association",
        countryId: "US",
        kind: "established",
        policyArea: "gun_rights",
        treasury: 12000,
        actionBudget: 10,
        disbursementPct: 0,
        scrutiny: 0,
        restrictedUntilTurn: null,
        unallocatedReceipts: 0,
        raceSpend: {},
        createdAt: now,
        updatedAt: now,
      },
    ]);
    memory.seed("politicalGroupContributions", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        contributorKind: "corporation",
        contributorId: corpId,
        contributorName: "Acme Defense",
        totalContributed: 25000,
        lastContributionTurn: 48,
        lastContributionAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    memory.seed("politicalGroupLedger", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        turn: 49,
        createdAt: now,
        type: "ad_spend",
        direction: "debit",
        amount: 3500,
        targetKind: "candidate",
        targetId: candId,
        targetName: "Alice Candidate",
        candidateId: candId,
        memo: "Support campaign ad",
      },
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        turn: 50,
        createdAt: now,
        type: "ad_spend",
        direction: "debit",
        amount: 1500,
        targetKind: "candidate",
        targetId: candId,
        targetName: "Alice Candidate",
        candidateId: candId,
        memo: "Support campaign ad",
      },
    ]);
    memory.seed("bills", [{ _id: billId, title: "Range Access Act", status: "active" }]);
    memory.seed("billSwayOffers", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        billId,
        targetKind: "character",
        targetId: legId,
        targetName: "Rep. Bob Smith",
        direction: "for",
        mode: "conditional",
        amount: 4000,
        anchorAmount: 4000,
        force: 3,
        status: "completed",
        createdByCharacterId: legId,
        createdTurn: 49,
        acceptedTurn: 49,
        resolvedTurn: 50,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const [cards, detail] = await Promise.all([
      listPoliticalGroupCards(memory as unknown as Db, "US", null),
      getPoliticalGroupDetail(memory as unknown as Db, groupId, null),
    ]);

    expect(cards).toHaveLength(1);
    expect(cards[0].logoUrl).toContain("National_Rifle_Association_official_logo.svg");
    expect(cards[0].totalRaised).toBe(25000);
    expect(cards[0].totalSpent).toBe(9000);
    expect(cards[0].topDonor?.name).toBe("Acme Defense");
    expect(cards[0].topRecipient).toEqual({
      kind: "candidate",
      id: candId.toString(),
      name: "Alice Candidate",
      category: "ad_support",
      amount: 5000,
    });

    expect(detail.group.logoUrl).toContain("National_Rifle_Association_official_logo.svg");
    expect(detail.moneySummary).toEqual({
      totalRaised: 25000,
      totalSpent: 9000,
      adsSpent: 5000,
      lobbyingSpent: 4000,
      payoutsPaid: 0,
      pendingOffersTotal: 0,
    });
    expect(detail.recipients.map((r) => [r.name, r.category, r.amount])).toEqual([
      ["Alice Candidate", "ad_support", 5000],
      ["Rep. Bob Smith", "lobbying", 4000],
    ]);
  });
});
