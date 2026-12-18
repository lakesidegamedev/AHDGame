import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { collectPlayerTimeline, loadPlayerTimeline } from "./loadPlayerTimeline";
import type { TimelineContext } from "./types";

function mockCursor<T>(rows: T[]) {
  return {
    project: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    toArray: vi.fn(async () => rows),
  };
}

describe("collectPlayerTimeline", () => {
  it("merges, deduplicates, isolates failed sources, and sorts by urgency", async () => {
    const db = createMockDb();
    const charId = new ObjectId();
    const corpId = new ObjectId();
    const ctx: TimelineContext = {
      db: db as unknown as Db,
      characterId: charId,
      characterName: "Sen. Blair",
      charKey: charId.toString(),
      countryId: "US",
      currentTurn: 240,
      preset: "2027-default",
      now: new Date("2026-12-18T12:00:00Z"),
      dueSoonCtx: {
        db: db as unknown as Db,
        characterId: charId,
        charKey: charId.toString(),
        countryId: "US",
        currentTurn: 240,
        preset: "2027-default",
        now: new Date("2026-12-18T12:00:00Z"),
        seats: [],
      },
      ceoCorporations: [{ _id: corpId, sequentialId: 12, name: "Apex Steel" }],
      cabinetOffices: [],
    };

    const result = await collectPlayerTimeline(ctx, [
      async () => [
        {
          id: "plant:1",
          category: "construction",
          role: "corporation",
          ownerLabel: "Apex Steel",
          corporationId: corpId.toString(),
          corporationName: "Apex Steel",
          title: "Ohio Plant",
          status: "in_progress",
          actionRequired: false,
          timingKind: "estimated_finish",
          milestoneLabel: "Estimated finish on turn 245",
          dueTurn: 245,
          dueAt: null,
          href: "/corporation/12",
        },
        {
          id: "dup:1",
          category: "politics",
          role: "office",
          ownerLabel: "Bill vote",
          title: "Budget Act",
          status: "action_required",
          actionRequired: true,
          timingKind: "due_turn",
          milestoneLabel: "Due on turn 241",
          dueTurn: 241,
          dueAt: null,
          href: "/congress/bills/1",
        },
      ],
      async () => {
        throw new Error("simulated source error");
      },
      async () => [
        {
          id: "dup:1",
          category: "politics",
          role: "office",
          ownerLabel: "Bill vote",
          title: "Budget Act",
          status: "action_required",
          actionRequired: true,
          timingKind: "due_turn",
          milestoneLabel: "Due on turn 241",
          dueTurn: 241,
          dueAt: null,
          href: "/congress/bills/1",
        },
      ],
    ]);

    expect(result.currentTurn).toBe(240);
    expect(result.corporations).toEqual([{ id: corpId.toString(), name: "Apex Steel" }]);
    expect(result.items.map((i) => i.id)).toEqual(["dup:1", "plant:1"]);
    expect(result.counts).toEqual({
      total: 2,
      actionRequired: 1,
      inProgress: 1,
      waiting: 0,
      stalled: 0,
      completed: 0,
    });
  });

  it("returns null when user has no active playable character", async () => {
    const db = createMockDb();
    db.collection("users").findOne.mockResolvedValue({ activeCharacterId: null });
    expect(await loadPlayerTimeline(db as unknown as Db, new ObjectId().toString())).toBeNull();
  });

  it("loads active corp build orders and share issuances for a CEO player", async () => {
    const db = createMockDb();
    const userId = new ObjectId();
    const charId = new ObjectId();
    const corpId = new ObjectId();

    db.collection("users").findOne.mockResolvedValue({
      _id: userId,
      activeCharacterId: charId,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });
    db.collection("characters").findOne.mockResolvedValue({
      _id: charId,
      name: "Alice Doe",
      countryId: "US",
      party: "independent",
      homeState: "OH",
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      turn: 735,
      preset: "2027-default",
    });
    db.collection("electedOfficials").find.mockReturnValue(mockCursor([]));
    db.collection("cabinetMembers").find.mockReturnValue(mockCursor([]));
    db.collection("corporations").find.mockReturnValue(
      mockCursor([
        {
          _id: corpId,
          sequentialId: 8,
          name: "Midwest Manufacturing",
          countryId: "US",
          pendingShareIssuance: {
            requestedShares: 4_000_000,
            remainingShares: 2_500_000,
            source: "direct",
            createdAtTurn: 733,
            initialPriceLocal: 15,
          },
        },
      ])
    );
    db.collection("electionCandidates").find.mockReturnValue(mockCursor([]));
    db.collection("shareOrders").find.mockReturnValue(mockCursor([]));
    db.collection("bonds").find.mockReturnValue(mockCursor([]));
    db.collection("bankLoans").find.mockReturnValue(mockCursor([]));
    db.collection("corporationVotes").find.mockReturnValue(mockCursor([]));
    db.collection("corporateSectors").find.mockReturnValue(
      mockCursor([
        {
          _id: new ObjectId(),
          corporationId: corpId,
          sectorType: "manufacturing",
          countryId: "US",
          stateCode: "OH",
          buildQueue: [
            {
              unitsOrdered: 100,
              unitsDelivered: 40,
              startTurn: 730,
              onlineTurn: 745,
              capexMode: "material_v1",
              bottleneckCommodity: "steel",
            },
          ],
        },
      ])
    );
    db.collection("manufacturingProductProjectsV2").find.mockReturnValue(mockCursor([]));

    const result = await loadPlayerTimeline(db as unknown as Db, userId.toString());
    expect(result).not.toBeNull();
    expect(result?.items.some((i) => i.id.startsWith("share-issue:"))).toBe(true);
    expect(result?.items.some((i) => i.id.startsWith("build:"))).toBe(true);
  });
});
