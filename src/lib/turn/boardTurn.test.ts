import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import type { Db } from "mongodb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

describe("board election cycle notification", () => {
  it("notifies board participants when a seat term expires and marks the seat", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const directorId = new ObjectId();
    const userId = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      userId,
      ceoId: directorId,
      ceoType: "character",
      shareholders: [{ characterId: directorId, shares: 100 }],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: directorId,
          directorName: "Director",
          termStartTurn: 0,
          termEndTurn: 5,
        },
      ],
      boardAgenda: [],
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: directorId, userId }]),
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 5);

    const ops = db.collectionMocks.corporations!.bulkWrite.mock.calls[0][0] as Array<{
      updateOne?: { update?: { $set?: Record<string, unknown> } };
    }>;
    expect(
      ops.some((op) => op.updateOne?.update?.$set?.["boardOfDirectors.0.electionNoticeTurn"] === 5)
    ).toBe(true);

    const inserted = db.collectionMocks.notifications!.insertMany.mock.calls[0][0] as Array<{
      type: string;
      metadata?: Record<string, unknown>;
    }>;
    expect(inserted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "board_election_opened",
          metadata: expect.objectContaining({
            corporationId: corpId.toHexString(),
            recipientCharacterId: directorId.toHexString(),
          }),
        }),
      ])
    );
  });

  it.each(["incumbent", "vacant at proposal", "previous CEO", "unstamped"] as const)(
    "resolves a rejected CEO confidence vote targeting: %s",
    async (target) => {
      const db = createMockDb();
      const corpId = new ObjectId();
      const ceoId = new ObjectId();
      const directorId = new ObjectId();
      const ceoUserId = new ObjectId();
      const directorUserId = new ObjectId();
      db.collection("corporations");
      db.collection("characters");
      db.collection("notifications");
      db.collection("newsPosts");
      db.collection("corporationCeoVotes");
      const corp = {
        _id: corpId,
        name: "Test Corp",
        userId: ceoUserId,
        ceoId,
        ceoType: "character",
        ceoVacant: false,
        ceoSalary: 250,
        shareholders: [{ characterId: directorId, shares: 100 }],
        boardOfDirectors: [
          {
            seat: 0,
            directorCharacterId: directorId,
            directorName: "Director",
            termStartTurn: 0,
            termEndTurn: 20,
          },
        ],
        boardAgenda: [
          {
            id: "agenda-1",
            type: "ceo_confidence",
            title: "CEO confidence",
            description: "Vote on the CEO",
            status: "pending",
            proposedTurn: 0,
            yesVotes: 1,
            noVotes: 2,
            targetCeoId:
              target === "incumbent"
                ? ceoId.toString()
                : target === "previous CEO"
                  ? new ObjectId().toString()
                  : target === "vacant at proposal"
                    ? null
                    : undefined,
            abstentions: 0,
          },
        ],
        boardElectionCandidates: [],
        boardElectionVotes: {},
        boardElectionOpposeVotes: {},
        boardRecallVotes: {},
        earningsHistory: [500, -1200],
        sharePrice: 80,
        fundamentalSharePrice: 100,
        liquidCapital: 400,
        dividendRate: 5,
      };
      db.collectionMocks.corporations!.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([corp]),
      });
      db.collectionMocks.characters!.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          { _id: ceoId, name: "Ousted CEO", userId: ceoUserId },
          { _id: directorId, name: "Director", userId: directorUserId },
        ]),
      });
      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockResolvedValue(db as never);

      const { processBoardTurn } = await import("./boardTurn");
      const result = await processBoardTurn(db as unknown as Db, 6);
      expect(result.warnings).toEqual([]);

      const ops = db.collectionMocks.corporations!.bulkWrite.mock.calls[0][0] as Array<{
        updateOne?: {
          filter?: Record<string, unknown>;
          update?: { $set?: Record<string, unknown>; $unset?: Record<string, unknown> };
          arrayFilters?: Array<Record<string, unknown>>;
        };
      }>;
      if (target !== "incumbent") {
        const updates = ops.map((op) => op.updateOne?.update);
        expect(updates.some((update) => update?.$set?.["boardAgenda.$.status"] === "tabled")).toBe(
          true
        );
        expect(
          updates.some(
            (update) =>
              update?.$set?.ceoOusterPricePenalty !== undefined ||
              update?.$unset?.ceoId !== undefined
          )
        ).toBe(false);
        expect(db.collectionMocks.newsPosts!.insertMany).not.toHaveBeenCalled();
        expect(db.collectionMocks.corporationCeoVotes!.deleteMany).not.toHaveBeenCalled();
        return;
      }
      const agendaOp = ops.find(
        (op) => op.updateOne?.update?.$set?.["boardAgenda.$.status"] === "rejected"
      );
      expect(agendaOp).toBeTruthy();
      const set = agendaOp!.updateOne!.update!.$set!;
      expect(set.ceoVacant).toBe(true);
      expect(set.ceoVacantSinceTurn).toBe(6);
      expect(set.ceoOusterPricePenalty).toEqual({ multiplier: 0.95, untilTurn: 26 });
      expect(set.ceoOusterCooldowns).toEqual({ [ceoId.toString()]: 54 });
      expect(agendaOp!.updateOne!.update!.$unset).toEqual(
        expect.objectContaining({
          ceoId: "",
          pendingCeoCharacterId: "",
          ceoInterim: "",
          caretakerCeo: "",
        })
      );
      expect(
        ops.some((op) =>
          op.updateOne?.filter?.ceoHistory === undefined
            ? false
            : (op.updateOne.filter as { ceoHistory?: unknown }).ceoHistory !== undefined &&
              Array.isArray(op.updateOne.arrayFilters) &&
              String(op.updateOne.arrayFilters[0]?.["t.holderId"]) === ceoId.toString()
        )
      ).toBe(true);

      const newsPosts = db.collectionMocks.newsPosts!.insertMany.mock.calls[0][0] as Array<{
        title?: string;
        content?: string;
        category?: string;
      }>;
      expect(db.collectionMocks.newsPosts!.insertOne).not.toHaveBeenCalled();
      const news = newsPosts[0]!;
      expect(news.title).toBe("Test Corp CEO OUSTED BY BOARD OF DIRECTORS");
      expect(news.category).toBe("general");
      expect(news.content?.startsWith("Ayes: 1, Nos: 2.")).toBe(true);
      expect(news.content).toContain("5% penalty for the next 20 turns");
      expect(news.content).toContain("48 turns");
      expect(news.content).not.toMatch(/[\u2013\u2014]/);

      const notifications = db.collectionMocks.notifications!.insertMany.mock.calls[0][0] as Array<{
        type: string;
      }>;
      expect(notifications.some((n) => n.type === "ceo_ousted")).toBe(true);
      expect(db.collectionMocks.corporationCeoVotes!.deleteMany).toHaveBeenCalledWith({
        corporationId: { $in: [corpId] },
      });
    }
  );

  it("keeps a board seat election open for six turns", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const voter = new ObjectId();
    const candidate = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      shareholders: [{ characterId: voter, shares: 100 }],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: null,
          directorName: null,
          termStartTurn: 0,
          termEndTurn: 0,
        },
      ],
      boardAgenda: [],
      boardElectionCandidates: [
        { characterId: candidate.toString(), name: "Candidate", seat: 0, shares: 100 },
      ],
      boardElectionVotes: { "0": { [voter.toString()]: candidate.toString() } },
      boardElectionVoteOpenedTurn: { "0": 0 },
      boardElectionOpposeVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    const early = await processBoardTurn(db as unknown as Db, 2);
    expect(early.electionsResolved).toBe(0);
    type Op = { updateOne?: { update?: { $set?: Record<string, unknown> } } };
    const earlyOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(
      earlyOps.some((op) => op.updateOne?.update?.$set?.["boardOfDirectors.0.directorName"])
    ).toBe(false);
    expect(earlyOps.some((op) => op.updateOne?.update?.$set?.boardElectionVotes)).toBe(false);

    const later = await processBoardTurn(db as unknown as Db, 3);
    expect(later.electionsResolved).toBe(1);
    const laterOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(
      laterOps.some(
        (op) => op.updateOne?.update?.$set?.["boardOfDirectors.0.directorName"] === "Candidate"
      )
    ).toBe(true);
    const clearOp = laterOps.find(
      (op) => op.updateOne?.update?.$set?.boardElectionVotes !== undefined
    );
    expect(clearOp?.updateOne?.update?.$set).toMatchObject({
      boardElectionVotes: {},
      boardElectionVoteOpenedTurn: {},
    });
  });

  it("offers the CEO seat only after six turns of board voting", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const directorA = new ObjectId();
    const directorB = new ObjectId();
    const directorC = new ObjectId();
    const candidate = new ObjectId();
    const candidateUserId = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    db.collection("corporationCeoVotes");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      ceoVacant: true,
      ceoId: undefined,
      pendingCeoCharacterId: null,
      ceoVoteOpenedTurn: 20,
      shareholders: [],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: directorA,
          directorName: "A",
          termStartTurn: 0,
          termEndTurn: 100,
        },
        {
          seat: 1,
          directorCharacterId: directorB,
          directorName: "B",
          termStartTurn: 0,
          termEndTurn: 100,
        },
        {
          seat: 2,
          directorCharacterId: directorC,
          directorName: "C",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardAgenda: [],
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: candidate, userId: candidateUserId }]),
    });
    db.collectionMocks.corporationCeoVotes!.find.mockReturnValue({
      toArray: async () => [
        {
          _id: new ObjectId(),
          corporationId: corpId,
          voterCharacterId: directorA,
          candidateCharacterId: candidate,
          createdAt: new Date(1),
        },
        {
          _id: new ObjectId(),
          corporationId: corpId,
          voterCharacterId: directorB,
          candidateCharacterId: candidate,
          createdAt: new Date(2),
        },
      ],
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 22);
    type Op = { updateOne?: { update?: { $set?: Record<string, unknown> } } };
    const earlyOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(earlyOps.some((op) => op.updateOne?.update?.$set?.pendingCeoCharacterId)).toBe(false);
    const earlyNotifications = (db.collectionMocks.notifications!.insertMany.mock.calls.at(
      -1
    )?.[0] ?? []) as Array<{ type: string }>;
    expect(earlyNotifications.some((n) => n.type === "ceo_vote_offer")).toBe(false);

    await processBoardTurn(db as unknown as Db, 23);
    const laterOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(
      laterOps.some(
        (op) =>
          op.updateOne?.update?.$set?.pendingCeoCharacterId?.toString() === candidate.toString()
      )
    ).toBe(true);
    const notifications = db.collectionMocks.notifications!.insertMany.mock.calls.at(
      -1
    )?.[0] as Array<{
      type: string;
      userId?: ObjectId;
    }>;
    expect(
      notifications.some((n) => n.type === "ceo_vote_offer" && n.userId?.equals(candidateUserId))
    ).toBe(true);
  });

  it("offers the CEO seat from legacy votes that have no open turn", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const directorA = new ObjectId();
    const directorB = new ObjectId();
    const candidate = new ObjectId();
    const candidateUserId = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    db.collection("corporationCeoVotes");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      ceoVacant: true,
      ceoId: undefined,
      pendingCeoCharacterId: null,
      shareholders: [],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: directorA,
          directorName: "A",
          termStartTurn: 0,
          termEndTurn: 100,
        },
        {
          seat: 1,
          directorCharacterId: directorB,
          directorName: "B",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardAgenda: [],
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: candidate, userId: candidateUserId }]),
    });
    db.collectionMocks.corporationCeoVotes!.find.mockReturnValue({
      toArray: async () => [
        {
          _id: new ObjectId(),
          corporationId: corpId,
          voterCharacterId: directorA,
          candidateCharacterId: candidate,
          createdAt: new Date(1),
        },
        {
          _id: new ObjectId(),
          corporationId: corpId,
          voterCharacterId: directorB,
          candidateCharacterId: candidate,
          createdAt: new Date(2),
        },
      ],
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 26);
    type Op = { updateOne?: { update?: { $set?: Record<string, unknown> } } };
    const ops = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ?? []) as Op[];
    expect(
      ops.some(
        (op) =>
          op.updateOne?.update?.$set?.pendingCeoCharacterId?.toString() === candidate.toString()
      )
    ).toBe(true);
    const notifications = (db.collectionMocks.notifications!.insertMany.mock.calls.at(-1)?.[0] ??
      []) as Array<{ type: string }>;
    expect(notifications.some((n) => n.type === "ceo_vote_offer")).toBe(true);
  });

  it("skips legacy CEO vote lookups for accepted and idle corporations", async () => {
    const db = createMockDb();
    const acceptedCorpId = new ObjectId();
    const idleCorpId = new ObjectId();
    const incumbent = new ObjectId();
    const director = new ObjectId();
    const candidate = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    db.collection("corporationCeoVotes");
    const board = [
      {
        seat: 0,
        directorCharacterId: director,
        directorName: "Director",
        termStartTurn: 0,
        termEndTurn: 100,
      },
    ];
    const acceptedCorp = {
      _id: acceptedCorpId,
      name: "Accepted Corp",
      ceoId: incumbent,
      ceoType: "character",
      ceoVacant: false,
      pendingCeoCharacterId: null,
      shareholders: [],
      boardOfDirectors: board,
      boardAgenda: [],
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    const idleCorp = {
      _id: idleCorpId,
      name: "Idle Corp",
      ceoId: new ObjectId(),
      ceoType: "character",
      shareholders: [],
      boardOfDirectors: board,
      boardAgenda: [],
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([acceptedCorp, idleCorp]),
    });
    db.collectionMocks.corporationCeoVotes!.find.mockReturnValue({
      toArray: async () => [
        {
          _id: new ObjectId(),
          corporationId: acceptedCorpId,
          voterCharacterId: director,
          candidateCharacterId: candidate,
          createdAt: new Date(1),
        },
      ],
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 26);
    expect(db.collectionMocks.corporationCeoVotes!.find).not.toHaveBeenCalled();
  });

  it("clears a pending CEO offer when the candidate is on ouster cooldown", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const director = new ObjectId();
    const candidate = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      ceoVacant: true,
      ceoId: undefined,
      pendingCeoCharacterId: candidate,
      ceoOusterCooldowns: { [candidate.toString()]: 40 },
      shareholders: [],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: director,
          directorName: "Director",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardAgenda: [],
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 26);
    type Op = {
      updateOne?: { update?: { $unset?: Record<string, string>; $set?: Record<string, unknown> } };
    };
    const ops = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ?? []) as Op[];
    expect(ops.some((op) => op.updateOne?.update?.$unset?.pendingCeoCharacterId === "")).toBe(true);
  });

  it("does not offer a declined CEO candidate again on the next turn", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const directorA = new ObjectId();
    const directorB = new ObjectId();
    const directorC = new ObjectId();
    const candidate = new ObjectId();
    const candidateUserId = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    db.collection("corporationCeoVotes");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      ceoVacant: true,
      ceoId: undefined,
      pendingCeoCharacterId: null,
      ceoDeclinedCandidateId: candidate,
      ceoVoteOpenedTurn: 20,
      shareholders: [],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: directorA,
          directorName: "A",
          termStartTurn: 0,
          termEndTurn: 100,
        },
        {
          seat: 1,
          directorCharacterId: directorB,
          directorName: "B",
          termStartTurn: 0,
          termEndTurn: 100,
        },
        {
          seat: 2,
          directorCharacterId: directorC,
          directorName: "C",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardAgenda: [],
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: candidate, userId: candidateUserId }]),
    });
    db.collectionMocks.corporationCeoVotes!.find.mockReturnValue({
      toArray: async () => [
        {
          _id: new ObjectId(),
          corporationId: corpId,
          voterCharacterId: directorA,
          candidateCharacterId: candidate,
          createdAt: new Date(1),
        },
        {
          _id: new ObjectId(),
          corporationId: corpId,
          voterCharacterId: directorB,
          candidateCharacterId: candidate,
          createdAt: new Date(2),
        },
      ],
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 26);
    type Op = { updateOne?: { update?: { $set?: Record<string, unknown> } } };
    const ops = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ?? []) as Op[];
    expect(ops.some((op) => op.updateOne?.update?.$set?.pendingCeoCharacterId)).toBe(false);
    const notifications = (db.collectionMocks.notifications!.insertMany.mock.calls.at(-1)?.[0] ??
      []) as Array<{ type: string }>;
    expect(notifications.some((n) => n.type === "ceo_vote_offer")).toBe(false);
  });

  it("keeps a board candidate while no votes have been cast", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const candidate = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      shareholders: [],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: null,
          directorName: null,
          termStartTurn: 0,
          termEndTurn: 0,
        },
      ],
      boardAgenda: [],
      boardElectionCandidates: [
        { characterId: candidate.toString(), name: "Candidate", seat: 0, shares: 100 },
      ],
      boardElectionVotes: {},
      boardElectionOpposeVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 5);
    type Op = { updateOne?: { update?: { $set?: Record<string, unknown> } } };
    const ops = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ?? []) as Op[];
    expect(
      ops.some((op) => op.updateOne?.update?.$set?.boardElectionCandidates !== undefined)
    ).toBe(false);
    expect(ops.some((op) => op.updateOne?.update?.$set?.boardElectionVotes !== undefined)).toBe(
      false
    );
  });

  it("uses net support for board elections and clears opposition votes", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const voterA = new ObjectId();
    const voterB = new ObjectId();
    const voterC = new ObjectId();
    const candidateA = new ObjectId();
    const candidateB = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      shareholders: [
        { characterId: voterA, shares: 100 },
        { characterId: voterB, shares: 100 },
        { characterId: voterC, shares: 100 },
      ],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: null,
          directorName: null,
          termStartTurn: 0,
          termEndTurn: 5,
        },
      ],
      boardAgenda: [],
      boardElectionCandidates: [
        { characterId: candidateA.toString(), name: "Candidate A", seat: 0, shares: 100 },
        { characterId: candidateB.toString(), name: "Candidate B", seat: 0, shares: 50 },
      ],
      boardElectionVotes: {
        "0": {
          [voterA.toString()]: candidateA.toString(),
          [voterC.toString()]: candidateB.toString(),
        },
      },
      boardElectionOpposeVotes: { "0": { [voterB.toString()]: candidateA.toString() } },
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 5);

    const ops = db.collectionMocks.corporations!.bulkWrite.mock.calls[0][0] as Array<{
      updateOne?: { update?: { $set?: Record<string, unknown> } };
    }>;
    const winnerOp = ops.find(
      (op) => op.updateOne?.update?.$set?.["boardOfDirectors.0.directorName"] === "Candidate B"
    );
    expect(winnerOp).toBeTruthy();
    expect(winnerOp!.updateOne!.update!.$set!["boardOfDirectors.0.votesReceived"]).toBe(100);
    const clearOp = ops.find(
      (op) => op.updateOne?.update?.$set?.boardElectionOpposeVotes !== undefined
    );
    expect(clearOp?.updateOne?.update?.$set?.boardElectionOpposeVotes).toEqual({});
  });

  it("keeps board agenda votes open for at least six turns", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const directorId = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      shareholders: [],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: directorId,
          directorName: "Director",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardAgenda: [
        {
          id: "agenda-1",
          type: "policy_change",
          title: "Policy change",
          description: "Change a policy",
          status: "pending",
          proposedTurn: 0,
          yesVotes: 1,
          noVotes: 0,
          abstentions: 0,
        },
      ],
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 2);
    type Op = { updateOne?: { update?: { $set?: Record<string, unknown> } } };
    const earlyOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(
      earlyOps.some((op) => op.updateOne?.update?.$set?.["boardAgenda.$.status"] !== undefined)
    ).toBe(false);

    await processBoardTurn(db as unknown as Db, 3);
    const laterOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(
      laterOps.some((op) => op.updateOne?.update?.$set?.["boardAgenda.$.status"] === "approved")
    ).toBe(true);
  });

  it("opens class consent after the board approves a WVR change", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const directorId = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      shareholders: [{ characterId: directorId, shares: 100 }],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: directorId,
          directorName: "Director",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardAgenda: [
        {
          id: "agenda-1",
          type: "voting_structure_change",
          title: "Adopt WVR",
          description: "Adopt weighted voting rights",
          status: "pending",
          proposedTurn: 0,
          yesVotes: 1,
          noVotes: 0,
          abstentions: 0,
          superShareMultiplier: 5,
        },
      ],
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 6);
    type Op = { updateOne?: { update?: { $set?: Record<string, unknown> } } };
    const ops = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ?? []) as Op[];
    const agendaOp = ops.find(
      (op) => op.updateOne?.update?.$set?.["boardAgenda.$.status"] === "pending_class_consent"
    );
    expect(agendaOp).toBeTruthy();
    expect(agendaOp?.updateOne?.update?.$set?.votingStructureConsent).toMatchObject({
      agendaId: "agenda-1",
      targetMultiplier: 5,
      targetClass: "common",
      openedTurn: 6,
      votes: {},
    });
    expect(ops.some((op) => op.updateOne?.update?.$set?.superShareMultiplier !== undefined)).toBe(
      false
    );
  });

  it("updates the WVR multiplier when a common-class consent vote passes after board approval", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const directorId = new ObjectId();
    const founderId = new ObjectId();
    const commonA = new ObjectId();
    const commonB = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      ceoId: founderId,
      ceoType: "character",
      superShareMultiplier: 2,
      superSharesAdoptedAtTurn: 1,
      shareholders: [
        { characterId: founderId, shares: 100, superShares: 100 },
        { characterId: commonA, shares: 400, superShares: 0 },
        { characterId: commonB, shares: 100, superShares: 0 },
      ],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: directorId,
          directorName: "Director",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardAgenda: [
        {
          id: "agenda-1",
          type: "voting_structure_change",
          title: "Raise WVR",
          description: "Raise the multiplier to 5x",
          status: "pending",
          proposedTurn: 0,
          yesVotes: 1,
          noVotes: 0,
          abstentions: 0,
          superShareMultiplier: 5,
        },
      ],
      votingStructureConsent: undefined as
        | {
            agendaId: string;
            targetMultiplier: number | null;
            targetClass: "common" | "weighted";
            openedTurn: number;
            votes: Record<string, string>;
          }
        | undefined,
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 6);
    type Op = {
      updateOne?: { update?: { $set?: Record<string, unknown>; $unset?: Record<string, string> } };
    };
    const boardOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    const agendaOp = boardOps.find(
      (op) => op.updateOne?.update?.$set?.["boardAgenda.$.status"] === "pending_class_consent"
    );
    expect(agendaOp?.updateOne?.update?.$set?.votingStructureConsent).toMatchObject({
      agendaId: "agenda-1",
      targetMultiplier: 5,
      targetClass: "common",
      openedTurn: 6,
      votes: {},
    });

    corp.boardAgenda[0].status = "pending_class_consent";
    corp.votingStructureConsent = {
      agendaId: "agenda-1",
      targetMultiplier: 5,
      targetClass: "common",
      openedTurn: 6,
      votes: {
        [founderId.toString()]: "no",
        [commonA.toString()]: "yes",
        [commonB.toString()]: "no",
      },
    };

    await processBoardTurn(db as unknown as Db, 8);
    const earlyOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(earlyOps.some((op) => op.updateOne?.update?.$set?.votingStructureConsent === null)).toBe(
      false
    );

    await processBoardTurn(db as unknown as Db, 9);
    const laterOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    const consentOp = laterOps.find(
      (op) => op.updateOne?.update?.$set?.votingStructureConsent === null
    );
    expect(consentOp?.updateOne?.update?.$set?.["boardAgenda.$.status"]).toBe("approved");
    expect(consentOp?.updateOne?.update?.$set?.superShareMultiplier).toBe(5);
    expect(consentOp?.updateOne?.update?.$set?.superSharesAdoptedAtTurn).toBeUndefined();
    expect(consentOp?.updateOne?.update?.$set?.shareholders).toEqual([
      expect.objectContaining({ characterId: founderId, superShares: 100 }),
      expect.objectContaining({ characterId: commonA, superShares: 0 }),
      expect.objectContaining({ characterId: commonB, superShares: 0 }),
    ]);
  });

  it("applies a board-approved WVR removal only after weighted class consent passes", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const directorId = new ObjectId();
    const founderId = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      superShareMultiplier: 5,
      superSharesAdoptedAtTurn: 1,
      shareholders: [
        { characterId: founderId, shares: 100, superShares: 100 },
        { characterId: directorId, shares: 400, superShares: 0 },
      ],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: directorId,
          directorName: "Director",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardAgenda: [
        {
          id: "agenda-1",
          type: "voting_structure_change",
          title: "Remove WVR",
          description: "Return to single-class voting",
          status: "pending_class_consent",
          proposedTurn: 0,
          yesVotes: 1,
          noVotes: 0,
          abstentions: 0,
          superShareMultiplier: null,
        },
      ],
      votingStructureConsent: {
        agendaId: "agenda-1",
        targetMultiplier: null,
        targetClass: "weighted",
        openedTurn: 0,
        votes: { [founderId.toString()]: "yes", [directorId.toString()]: "no" },
      },
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 2);
    type Op = {
      updateOne?: { update?: { $set?: Record<string, unknown>; $unset?: Record<string, string> } };
    };
    const earlyOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(earlyOps.some((op) => op.updateOne?.update?.$set?.votingStructureConsent === null)).toBe(
      false
    );

    await processBoardTurn(db as unknown as Db, 3);
    const laterOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    const consentOp = laterOps.find(
      (op) => op.updateOne?.update?.$set?.votingStructureConsent === null
    );
    expect(consentOp).toBeTruthy();
    expect(consentOp?.updateOne?.update?.$set?.["boardAgenda.$.status"]).toBe("approved");
    expect(consentOp?.updateOne?.update?.$unset).toMatchObject({
      superShareMultiplier: "",
      superSharesAdoptedAtTurn: "",
    });
    const shareholders = consentOp?.updateOne?.update?.$set?.shareholders as Array<{
      superShares?: number;
    }>;
    expect(shareholders.every((holder) => holder.superShares === 0)).toBe(true);
  });

  it("keeps the voting structure unchanged when class consent fails", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const directorId = new ObjectId();
    const founderA = new ObjectId();
    const founderB = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      superShareMultiplier: 5,
      shareholders: [
        { characterId: founderA, shares: 100, superShares: 100 },
        { characterId: founderB, shares: 200, superShares: 200 },
        { characterId: directorId, shares: 400, superShares: 0 },
      ],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: directorId,
          directorName: "Director",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardAgenda: [
        {
          id: "agenda-1",
          type: "voting_structure_change",
          title: "Lower WVR",
          description: "Lower the multiplier",
          status: "pending_class_consent",
          proposedTurn: 0,
          yesVotes: 1,
          noVotes: 0,
          abstentions: 0,
          superShareMultiplier: 2,
        },
      ],
      votingStructureConsent: {
        agendaId: "agenda-1",
        targetMultiplier: 2,
        targetClass: "weighted",
        openedTurn: 0,
        votes: { [founderA.toString()]: "yes", [founderB.toString()]: "no" },
      },
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 6);
    type Op = {
      updateOne?: { update?: { $set?: Record<string, unknown>; $unset?: Record<string, string> } };
    };
    const ops = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ?? []) as Op[];
    const consentOp = ops.find((op) => op.updateOne?.update?.$set?.votingStructureConsent === null);
    expect(consentOp?.updateOne?.update?.$set?.["boardAgenda.$.status"]).toBe("rejected");
    expect(consentOp?.updateOne?.update?.$set?.superShareMultiplier).toBeUndefined();
    expect(consentOp?.updateOne?.update?.$set?.shareholders).toBeUndefined();
  });

  it.each([false, true])(
    "resolves a share-weighted board removal after six turns (replacement elected: %s)",
    async (replacementElected) => {
      const db = createMockDb();
      const corpId = new ObjectId();
      const directorId = new ObjectId();
      const voterA = new ObjectId();
      const voterB = new ObjectId();
      db.collection("corporations");
      db.collection("characters");
      db.collection("notifications");
      const corp = {
        _id: corpId,
        name: "Test Corp",
        userId: new ObjectId(),
        shareholders: [
          { characterId: voterA, shares: 100 },
          { characterId: voterB, shares: 900 },
        ],
        boardOfDirectors: [
          {
            seat: 0,
            directorCharacterId: directorId,
            directorName: "Director",
            termStartTurn: 0,
            termEndTurn: replacementElected ? 3 : 100,
          },
        ],
        boardAgenda: [],
        boardElectionCandidates: replacementElected
          ? [{ seat: 0, characterId: voterB.toString(), name: "Replacement", shares: 900 }]
          : [],
        boardElectionVotes: replacementElected
          ? { "0": { [voterB.toString()]: voterB.toString() } }
          : {},
        boardElectionVoteOpenedTurn: replacementElected ? { "0": 0 } : {},
        boardRecallVotes: { "0": { [voterA.toString()]: "yes" } },
        boardRecallVoteSeat: 0,
        boardRecallVoteDirectorId: directorId.toString(),
        boardRecallVoteOpenedTurn: 0,
        boardRecallCooldownUntilTurn: 24,
      };
      db.collectionMocks.corporations!.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([corp]),
      });
      db.collectionMocks.characters!.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
      });
      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockResolvedValue(db as never);

      const { processBoardTurn } = await import("./boardTurn");
      await processBoardTurn(db as unknown as Db, 2);
      type Op = { updateOne?: { update?: { $set?: Record<string, unknown> } } };
      const earlyOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
        []) as Op[];
      expect(
        earlyOps.some(
          (op) => op.updateOne?.update?.$set?.["boardOfDirectors.0.directorName"] === null
        )
      ).toBe(false);

      const result = await processBoardTurn(db as unknown as Db, 3);
      expect(result.electionsResolved).toBe(1);
      const laterOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
        []) as Op[];
      expect(
        laterOps.some(
          (op) => op.updateOne?.update?.$set?.["boardOfDirectors.0.directorName"] === null
        )
      ).toBe(!replacementElected);
      if (replacementElected) {
        expect(
          laterOps.some(
            (op) =>
              op.updateOne?.update?.$set?.["boardOfDirectors.0.directorName"] === "Replacement"
          )
        ).toBe(true);
      }
      const clearOp = laterOps.find(
        (op) => op.updateOne?.update?.$set?.boardRecallVoteSeat === null
      );
      expect(clearOp?.updateOne?.update?.$set).toMatchObject({
        boardRecallVotes: {},
        boardRecallVoteSeat: null,
        boardRecallVoteOpenedTurn: null,
      });
      // Each settled matter may write its own batch, in no promised order.
      const notifications = db.collectionMocks.notifications!.insertMany.mock.calls.flatMap(
        (call) => call[0] as Array<{ type: string }>
      );
      expect(notifications.some((n) => n.type === "board_recall_resolved")).toBe(
        !replacementElected
      );
    }
  );

  it("settles a board agenda item on the next turn when every seated director has voted", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const directorId = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      ceoId: directorId,
      ceoType: "character",
      ceoVacant: false,
      dividendRate: 5,
      shareholders: [],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: directorId,
          directorName: "Sole Director",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardAgenda: [
        {
          id: "agenda-1",
          type: "dividend_change",
          title: "Dividend rate change to 30%",
          description: "Raise the dividend",
          rate: 30,
          proposedBy: directorId.toString(),
          proposedTurn: 10,
          status: "pending",
          yesVotes: 1,
          noVotes: 0,
          abstentions: 0,
          votes: { [directorId.toString()]: "yes" },
        },
      ],
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 10);
    type Op = { updateOne?: { update?: { $set?: Record<string, unknown> } } };
    const earlyOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(
      earlyOps.some((op) => op.updateOne?.update?.$set?.["boardAgenda.$.status"] !== undefined)
    ).toBe(false);

    await processBoardTurn(db as unknown as Db, 11);
    const laterOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    const resolved = laterOps.find(
      (op) => op.updateOne?.update?.$set?.["boardAgenda.$.status"] === "approved"
    );
    expect(resolved?.updateOne?.update?.$set).toMatchObject({ dividendRate: 30 });
  });

  it("keeps an agenda item open for six turns while a seated director has not voted", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const directorA = new ObjectId();
    const directorB = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      ceoId: directorA,
      ceoType: "character",
      ceoVacant: false,
      dividendRate: 5,
      shareholders: [],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: directorA,
          directorName: "Director A",
          termStartTurn: 0,
          termEndTurn: 100,
        },
        {
          seat: 1,
          directorCharacterId: directorB,
          directorName: "Director B",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardAgenda: [
        {
          id: "agenda-1",
          type: "dividend_change",
          title: "Dividend rate change to 30%",
          description: "Raise the dividend",
          rate: 30,
          proposedBy: directorA.toString(),
          proposedTurn: 10,
          status: "pending",
          yesVotes: 1,
          noVotes: 0,
          abstentions: 0,
          votes: { [directorA.toString()]: "yes" },
        },
      ],
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 12);
    type Op = { updateOne?: { update?: { $set?: Record<string, unknown> } } };
    const earlyOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(
      earlyOps.some((op) => op.updateOne?.update?.$set?.["boardAgenda.$.status"] !== undefined)
    ).toBe(false);

    await processBoardTurn(db as unknown as Db, 13);
    const laterOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(
      laterOps.some((op) => op.updateOne?.update?.$set?.["boardAgenda.$.status"] === "approved")
    ).toBe(true);
  });

  it("offers the CEO seat on the next turn when every seated director has voted", async () => {
    const db = createMockDb();
    const corpId = new ObjectId();
    const directorId = new ObjectId();
    const candidate = new ObjectId();
    const candidateUserId = new ObjectId();
    db.collection("corporations");
    db.collection("characters");
    db.collection("notifications");
    db.collection("corporationCeoVotes");
    const corp = {
      _id: corpId,
      name: "Test Corp",
      ceoVacant: true,
      ceoId: undefined,
      pendingCeoCharacterId: null,
      ceoVoteOpenedTurn: 20,
      shareholders: [],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: directorId,
          directorName: "Sole Director",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardAgenda: [],
      boardElectionCandidates: [],
      boardElectionVotes: {},
      boardRecallVotes: {},
    };
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([corp]),
    });
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: candidate, userId: candidateUserId }]),
    });
    db.collectionMocks.corporationCeoVotes!.find.mockReturnValue({
      toArray: async () => [
        {
          _id: new ObjectId(),
          corporationId: corpId,
          voterCharacterId: directorId,
          candidateCharacterId: candidate,
          createdAt: new Date(1),
        },
      ],
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { processBoardTurn } = await import("./boardTurn");
    await processBoardTurn(db as unknown as Db, 20);
    type Op = { updateOne?: { update?: { $set?: Record<string, unknown> } } };
    const earlyOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(earlyOps.some((op) => op.updateOne?.update?.$set?.pendingCeoCharacterId)).toBe(false);

    await processBoardTurn(db as unknown as Db, 21);
    const laterOps = (db.collectionMocks.corporations!.bulkWrite.mock.calls.at(-1)?.[0] ??
      []) as Op[];
    expect(
      laterOps.some(
        (op) =>
          op.updateOne?.update?.$set?.pendingCeoCharacterId?.toString() === candidate.toString()
      )
    ).toBe(true);
  });
});
