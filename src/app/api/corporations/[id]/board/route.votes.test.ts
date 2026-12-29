import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuth: vi.fn(),
  requireAuthWithCharacter: vi.fn(),
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({ resolveCorporation: vi.fn() }));
vi.mock("@/lib/gameState", () => {
  const getGameState = vi.fn().mockResolvedValue({ currentTurn: 5 });
  return { getGameState, getGameStateCore: getGameState, getCachedGameStateCore: getGameState };
});

let db: MockDb;
const director = new ObjectId();
const holder = new ObjectId();
const corpId = new ObjectId();

async function post(body: unknown) {
  const { POST } = await import("./route");
  return POST(
    new Request("http://localhost/board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: corpId.toHexString() }) }
  );
}

async function get() {
  const { GET } = await import("./route");
  return GET(new Request("http://localhost/board"), {
    params: Promise.resolve({ id: corpId.toHexString() }),
  });
}

async function mockBoard(corporation: Record<string, unknown>, actor = director) {
  const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({
    ok: true,
    corporation: {
      _id: corpId,
      name: "Test Corp",
      boardOfDirectors: [{ seat: 0, directorCharacterId: actor, directorName: "Actor" }],
      ...corporation,
    },
  } as never);
  const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
  vi.mocked(requireAuthWithCharacter).mockResolvedValue({
    ok: true,
    user: { userId: new ObjectId(), character: { _id: actor, name: "Actor" } },
  } as never);
}

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("corporations");
  db.collection("characters");
  db.collection("bonds");
  db.collection("notifications");
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
});

describe("board agenda voting", () => {
  it.each([{ ceoId: null }, { ceoId: holder, ceoVacant: true }])(
    "refuses to open a confidence vote while the CEO seat is vacant (%j)",
    async (corp) => {
      await mockBoard(corp);
      const response = await post({
        action: "propose_agenda",
        type: "ceo_confidence",
        title: "CEO confidence",
        description: "Review the CEO",
      });
      expect(response.status).toBe(400);
      expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
    }
  );

  it("rejects a second vote from the same director", async () => {
    await mockBoard({
      boardAgenda: [
        {
          id: "agenda-1",
          status: "pending",
          yesVotes: 1,
          noVotes: 0,
          abstentions: 0,
          votes: { [director.toHexString()]: "yes" },
        },
      ],
    });
    const response = await post({ action: "vote_agenda", agendaId: "agenda-1", vote: "no" });
    expect(response.status).toBe(409);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("records one vote and guards the voter key atomically", async () => {
    await mockBoard({
      boardAgenda: [{ id: "agenda-1", status: "pending", yesVotes: 0, noVotes: 0, abstentions: 0 }],
    });
    const response = await post({ action: "vote_agenda", agendaId: "agenda-1", vote: "yes" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { message: string };
    expect(body.message).toContain("settle on the next turn");
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      {
        _id: corpId,
        boardAgenda: {
          $elemMatch: {
            id: "agenda-1",
            status: "pending",
            [`votes.${director.toHexString()}`]: { $exists: false },
          },
        },
      },
      {
        $inc: { "boardAgenda.$.yesVotes": 1 },
        $set: {
          [`boardAgenda.$.votes.${director.toHexString()}`]: "yes",
          updatedAt: expect.any(Date),
        },
      }
    );
  });
});

describe("board shareholder resolution voting", () => {
  it("rejects a second vote from the same shareholder", async () => {
    await mockBoard(
      {
        shareholders: [{ characterId: holder, shares: 100 }],
        shareholderProposals: [
          {
            id: "resolution-1",
            status: "open",
            votes: { [holder.toHexString()]: { vote: "yes", weight: 100 } },
          },
        ],
      },
      holder
    );
    const response = await post({
      action: "vote_resolution",
      resolutionId: "resolution-1",
      vote: "no",
    });
    expect(response.status).toBe(409);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("records one weighted vote and guards every voter key atomically", async () => {
    await mockBoard(
      {
        shareholders: [{ characterId: holder, shares: 100 }],
        shareholderProposals: [{ id: "resolution-1", status: "open", votes: {} }],
      },
      holder
    );
    const response = await post({
      action: "vote_resolution",
      resolutionId: "resolution-1",
      vote: "yes",
    });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      {
        _id: corpId,
        shareholderProposals: {
          $elemMatch: {
            id: "resolution-1",
            status: "open",
            [`votes.${holder.toHexString()}`]: { $exists: false },
          },
        },
      },
      {
        $inc: { "shareholderProposals.$.yesVotes": 100 },
        $set: {
          [`shareholderProposals.$.votes.${holder.toHexString()}`]: {
            vote: "yes",
            weight: 100,
          },
          updatedAt: expect.any(Date),
        },
      }
    );
  });
});

describe("board election actions", () => {
  it("forbids a sitting director from running for another seat", async () => {
    await mockBoard({
      shareholders: [{ characterId: director, shares: 100 }],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: director,
          directorName: "Actor",
          termStartTurn: 0,
          termEndTurn: 20,
        },
        {
          seat: 1,
          directorCharacterId: null,
          directorName: null,
          termStartTurn: 0,
          termEndTurn: 20,
        },
      ],
    });
    const response = await post({ action: "run_for_seat", seat: 1 });
    expect(response.status).toBe(403);
    expect((await response.json()).error).toContain("own seat");
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("allows a sitting director to run for re-election in their own seat", async () => {
    await mockBoard({
      shareholders: [{ characterId: director, shares: 100 }],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: director,
          directorName: "Actor",
          termStartTurn: 0,
          termEndTurn: 5,
        },
      ],
    });
    const response = await post({ action: "run_for_seat", seat: 0 });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledTimes(2);
  });

  it("starts the six-turn board election window when a vote is cast", async () => {
    const candidate = new ObjectId();
    await mockBoard(
      {
        shareholders: [{ characterId: holder, shares: 100 }],
        boardOfDirectors: [
          {
            seat: 0,
            directorCharacterId: null,
            directorName: null,
            termStartTurn: 0,
            termEndTurn: 5,
          },
        ],
        boardElectionCandidates: [
          { characterId: candidate.toHexString(), name: "Candidate", seat: 0, shares: 50 },
        ],
      },
      holder
    );
    const response = await post({
      action: "vote",
      candidateId: candidate.toHexString(),
      seat: 0,
    });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      { _id: corpId },
      {
        $set: expect.objectContaining({
          [`boardElectionVotes.0.${holder.toHexString()}`]: candidate.toHexString(),
          "boardElectionVoteOpenedTurn.0": 5,
        }),
        $unset: expect.objectContaining({
          [`boardElectionOpposeVotes.0.${holder.toHexString()}`]: "",
        }),
      }
    );
  });

  it("records an opposition vote and clears the voter's support vote", async () => {
    const candidate = new ObjectId();
    await mockBoard(
      {
        shareholders: [{ characterId: holder, shares: 100 }],
        boardOfDirectors: [
          {
            seat: 0,
            directorCharacterId: null,
            directorName: null,
            termStartTurn: 0,
            termEndTurn: 5,
          },
        ],
        boardElectionCandidates: [
          { characterId: candidate.toHexString(), name: "Candidate", seat: 0, shares: 50 },
        ],
      },
      holder
    );
    const response = await post({
      action: "oppose",
      candidateId: candidate.toHexString(),
      seat: 0,
    });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      { _id: corpId },
      {
        $set: expect.objectContaining({
          [`boardElectionOpposeVotes.0.${holder.toHexString()}`]: candidate.toHexString(),
        }),
        $unset: expect.objectContaining({
          [`boardElectionVotes.0.${holder.toHexString()}`]: "",
        }),
      }
    );
  });

  it("rejects opposition to a candidate who is not running for the seat", async () => {
    const candidate = new ObjectId();
    await mockBoard(
      {
        shareholders: [{ characterId: holder, shares: 100 }],
        boardOfDirectors: [
          {
            seat: 0,
            directorCharacterId: null,
            directorName: null,
            termStartTurn: 0,
            termEndTurn: 5,
          },
        ],
        boardElectionCandidates: [],
      },
      holder
    );
    const response = await post({
      action: "oppose",
      candidateId: candidate.toHexString(),
      seat: 0,
    });
    expect(response.status).toBe(400);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("cancels both support and opposition votes for the voter identities", async () => {
    await mockBoard(
      {
        shareholders: [{ characterId: holder, shares: 100 }],
        boardOfDirectors: [
          {
            seat: 0,
            directorCharacterId: null,
            directorName: null,
            termStartTurn: 0,
            termEndTurn: 5,
          },
        ],
      },
      holder
    );
    const response = await post({ action: "cancel_vote", seat: 0 });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      { _id: corpId },
      {
        $unset: expect.objectContaining({
          [`boardElectionVotes.0.${holder.toHexString()}`]: "",
          [`boardElectionOpposeVotes.0.${holder.toHexString()}`]: "",
          "boardElectionVoteOpenedTurn.0": "",
        }),
        $set: expect.objectContaining({ updatedAt: expect.any(Date) }),
      }
    );
  });

  it("withdraws the caller's board candidacy", async () => {
    await mockBoard(
      {
        boardElectionCandidates: [
          { characterId: holder.toHexString(), name: "Holder", seat: 0, shares: 100 },
        ],
      },
      holder
    );
    const response = await post({ action: "withdraw_candidacy" });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      { _id: corpId },
      {
        $pull: { boardElectionCandidates: { characterId: holder.toHexString() } },
        $set: { updatedAt: expect.any(Date) },
      }
    );
  });

  it("clears votes and the window when a board candidate withdraws", async () => {
    await mockBoard(
      {
        boardOfDirectors: [
          {
            seat: 0,
            directorCharacterId: null,
            directorName: null,
            termStartTurn: 0,
            termEndTurn: 5,
          },
        ],
        boardElectionCandidates: [
          { characterId: holder.toHexString(), name: "Holder", seat: 0, shares: 100 },
        ],
        boardElectionVotes: {
          "0": { [director.toHexString()]: holder.toHexString() },
        },
        boardElectionOpposeVotes: {
          "0": { [director.toHexString()]: holder.toHexString() },
        },
        boardElectionVoteOpenedTurn: { "0": 3 },
      },
      holder
    );
    const response = await post({ action: "withdraw_candidacy" });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      { _id: corpId },
      {
        $pull: { boardElectionCandidates: { characterId: holder.toHexString() } },
        $unset: {
          [`boardElectionVotes.0.${director.toHexString()}`]: "",
          [`boardElectionOpposeVotes.0.${director.toHexString()}`]: "",
          "boardElectionVoteOpenedTurn.0": "",
        },
        $set: { updatedAt: expect.any(Date) },
      }
    );
  });
});

describe("board agenda proposer display", () => {
  it("resolves legacy agenda proposers by name or seat number", async () => {
    const legacyNameId = holder;
    const seatOnlyId = new ObjectId();
    await mockBoard({
      boardSeatCount: 2,
      shareholders: [],
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: director,
          directorName: "Actor",
          termStartTurn: 0,
          termEndTurn: 48,
          votesReceived: 0,
          upForElection: false,
        },
        {
          seat: 1,
          directorCharacterId: seatOnlyId,
          directorName: null,
          termStartTurn: 0,
          termEndTurn: 48,
          votesReceived: 0,
          upForElection: false,
        },
      ],
      boardAgenda: [
        {
          id: "legacy-seat",
          type: "policy_change",
          title: "Legacy seat item",
          description: "Old item without a saved proposer name",
          proposedBy: director.toHexString(),
          proposedTurn: 1,
          status: "pending",
          yesVotes: 0,
          noVotes: 0,
          abstentions: 0,
        },
        {
          id: "legacy-name",
          type: "policy_change",
          title: "Legacy name item",
          description: "Old item from a character lookup",
          proposedBy: legacyNameId.toHexString(),
          proposedTurn: 1,
          status: "pending",
          yesVotes: 0,
          noVotes: 0,
          abstentions: 0,
        },
        {
          id: "legacy-fallback",
          type: "policy_change",
          title: "Legacy seat fallback item",
          description: "Old item with no character name",
          proposedBy: seatOnlyId.toHexString(),
          proposedTurn: 1,
          status: "pending",
          yesVotes: 0,
          noVotes: 0,
          abstentions: 0,
        },
      ],
    });
    const { requireAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { userId: new ObjectId(), character: { _id: director, name: "Actor" } },
    } as never);
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: legacyNameId, name: "Legacy Holder" }]),
    } as never);

    const response = await get();
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      agenda: Array<{ id: string; proposedByName: string | null; proposedBySeat: number | null }>;
    };
    const byId = new Map(body.agenda.map((item) => [item.id, item]));
    expect(byId.get("legacy-seat")).toMatchObject({
      proposedByName: "Actor",
      proposedBySeat: 0,
    });
    expect(byId.get("legacy-name")).toMatchObject({
      proposedByName: "Legacy Holder",
      proposedBySeat: null,
    });
    expect(byId.get("legacy-fallback")).toMatchObject({
      proposedByName: null,
      proposedBySeat: 1,
    });
  });

  it("reports the next-turn settlement for an agenda item every seated director has voted on", async () => {
    await mockBoard({
      boardSeatCount: 1,
      boardAgenda: [
        {
          id: "voted",
          type: "dividend_change",
          title: "Voted item",
          description: "Every seated director voted",
          proposedBy: director.toHexString(),
          proposedTurn: 3,
          status: "pending",
          yesVotes: 1,
          noVotes: 0,
          abstentions: 0,
          votes: { [director.toHexString()]: "yes" },
        },
        {
          id: "waiting",
          type: "dividend_change",
          title: "Waiting item",
          description: "No director has voted yet",
          proposedBy: director.toHexString(),
          proposedTurn: 3,
          status: "pending",
          yesVotes: 0,
          noVotes: 0,
          abstentions: 0,
          votes: {},
        },
      ],
    });
    const { requireAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { userId: new ObjectId(), character: { _id: director, name: "Actor" } },
    } as never);

    const response = await get();
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      agenda: Array<{ id: string; voteMinTurns: number }>;
    };
    const byId = new Map(body.agenda.map((item) => [item.id, item]));
    expect(byId.get("voted")?.voteMinTurns).toBe(1);
    expect(byId.get("waiting")?.voteMinTurns).toBe(3);
  });

  it("returns the election resolve turn for active board seat ballots", async () => {
    await mockBoard({
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: director,
          directorName: "Actor",
          termStartTurn: 0,
          termEndTurn: 0,
        },
      ],
      shareholders: [{ characterId: director, shares: 100 }],
      boardElectionCandidates: [
        { characterId: holder.toHexString(), name: "Holder", seat: 0, shares: 100 },
      ],
      boardElectionVotes: { "0": { [director.toHexString()]: holder.toHexString() } },
      boardElectionVoteOpenedTurn: { "0": 5 },
    });
    const { requireAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { userId: new ObjectId(), character: { _id: director, name: "Actor" } },
    } as never);
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    } as never);

    const response = await get();
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ballots: Array<{ seat: number; openedTurn: number | null; resolvesTurn: number | null }>;
    };
    expect(body.ballots[0]).toMatchObject({ seat: 0, openedTurn: 5, resolvesTurn: 8 });
  });

  it("returns class consent tally, resolvesTurn, and myVote for an eligible shareholder", async () => {
    const founder = new ObjectId();
    const otherHolder = new ObjectId();
    await mockBoard(
      {
        superShareMultiplier: 2,
        shareholders: [
          { characterId: founder, shares: 100, superShares: 100 },
          { characterId: holder, shares: 500, superShares: 0 },
          { characterId: otherHolder, shares: 300, superShares: 0 },
        ],
        votingStructureConsent: {
          agendaId: "agenda-1",
          targetMultiplier: 5,
          targetClass: "common",
          openedTurn: 5,
          votes: {
            [founder.toHexString()]: "yes",
            [holder.toHexString()]: "yes",
            [otherHolder.toHexString()]: "no",
          },
        },
      },
      holder
    );
    const { requireAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { userId: new ObjectId(), character: { _id: holder, name: "Holder" } },
    } as never);
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    } as never);
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    } as never);

    const response = await get();
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      votingStructureConsent: {
        agendaId: string;
        targetMultiplier: number;
        targetClass: string;
        openedTurn: number;
        resolvesTurn: number;
        yesShares: number;
        noShares: number;
        totalCast: number;
        passed: boolean;
        myVote: string | null;
      };
    };
    expect(body.votingStructureConsent).toMatchObject({
      agendaId: "agenda-1",
      targetMultiplier: 5,
      targetClass: "common",
      openedTurn: 5,
      resolvesTurn: 8,
      yesShares: 500,
      noShares: 300,
      totalCast: 800,
      passed: true,
      myVote: "yes",
    });
  });

  it("returns weighted class consent tally, resolvesTurn, and myVote for a weighted holder", async () => {
    const founder = new ObjectId();
    const commonHolder = new ObjectId();
    const otherWeighted = new ObjectId();
    await mockBoard(
      {
        superShareMultiplier: 4,
        shareholders: [
          { characterId: founder, shares: 100, superShares: 100 },
          { characterId: commonHolder, shares: 500, superShares: 0 },
          { characterId: otherWeighted, shares: 50, superShares: 50 },
        ],
        votingStructureConsent: {
          agendaId: "agenda-2",
          targetMultiplier: null,
          targetClass: "weighted",
          openedTurn: 5,
          votes: {
            [founder.toHexString()]: "yes",
            [commonHolder.toHexString()]: "yes",
            [otherWeighted.toHexString()]: "no",
          },
        },
      },
      founder
    );
    const { requireAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { userId: new ObjectId(), character: { _id: founder, name: "Founder" } },
    } as never);
    db.collectionMocks.corporations!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    } as never);
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    } as never);

    const response = await get();
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      votingStructureConsent: {
        agendaId: string;
        targetMultiplier: number | null;
        targetClass: string;
        openedTurn: number;
        resolvesTurn: number;
        yesShares: number;
        noShares: number;
        totalCast: number;
        passed: boolean;
        myVote: string | null;
      };
    };
    expect(body.votingStructureConsent).toEqual({
      agendaId: "agenda-2",
      targetMultiplier: null,
      targetClass: "weighted",
      openedTurn: 5,
      resolvesTurn: 8,
      yesShares: 100,
      noShares: 50,
      totalCast: 150,
      passed: true,
      myVote: "yes",
    });
  });
});

describe("board interim CEO appointment", () => {
  it("appoints an eligible candidate as interim CEO when the seat is vacant", async () => {
    const candidate = new ObjectId();
    await mockBoard({
      ceoVacant: true,
      ceoId: undefined,
      headquartersState: "US_CA",
      countryId: "US",
    });
    db.collectionMocks.characters!.findOne.mockResolvedValue({
      _id: candidate,
      name: "Interim Leader",
      userId: new ObjectId(),
      homeState: "US_CA",
      countryId: "US",
    });
    db.collectionMocks.corporations!.findOne.mockResolvedValue(null);
    const response = await post({
      action: "appoint_interim_ceo",
      characterId: candidate.toHexString(),
    });
    expect(response.status).toBe(200);
    const update = db.collectionMocks.corporations!.updateOne.mock.calls.find(
      ([, payload]: unknown[]) =>
        (payload as { $set?: Record<string, unknown> }).$set?.ceoInterim === true
    )?.[1] as { $set?: Record<string, unknown>; $unset?: Record<string, unknown> };
    expect(update?.$set).toMatchObject({
      ceoId: candidate,
      ceoType: "character",
      ceoVacant: false,
      ceoInterim: true,
    });
    expect(update?.$unset).toMatchObject({
      pendingCeoCharacterId: "",
      caretakerCeo: "",
      ceoVacantSinceTurn: "",
    });
  });

  it("blocks a board-ousted former CEO from an interim appointment during cooldown", async () => {
    const candidate = new ObjectId();
    await mockBoard({
      ceoVacant: true,
      ceoId: undefined,
      headquartersState: "US_CA",
      countryId: "US",
      ceoOusterCooldowns: { [candidate.toHexString()]: 53 },
    });
    db.collectionMocks.characters!.findOne.mockResolvedValue({
      _id: candidate,
      name: "Ousted Leader",
      userId: new ObjectId(),
      homeState: "US_CA",
      countryId: "US",
    });
    const response = await post({
      action: "appoint_interim_ceo",
      characterId: candidate.toHexString(),
    });
    expect(response.status).toBe(403);
    expect((await response.json()).error).toContain("48 more turns");
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("rejects interim appointment by a non-director", async () => {
    const candidate = new ObjectId();
    await mockBoard(
      {
        ceoVacant: true,
        boardOfDirectors: [
          {
            seat: 0,
            directorCharacterId: director,
            directorName: "Director",
            termStartTurn: 0,
            termEndTurn: 20,
          },
        ],
      },
      holder
    );
    const response = await post({
      action: "appoint_interim_ceo",
      characterId: candidate.toHexString(),
    });
    expect(response.status).toBe(403);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });
});

describe("weighted voting rights board actions", () => {
  it("proposes a WVR adoption with the chosen multiplier", async () => {
    await mockBoard({});
    const response = await post({
      action: "propose_agenda",
      type: "voting_structure_change",
      title: "Adopt WVR",
      description: "Adopt weighted voting rights",
      superShareMultiplier: 5,
    });
    expect(response.status).toBe(200);
    const update = db.collectionMocks.corporations!.updateOne.mock.calls.at(-1)?.[1] as {
      $push?: { boardAgenda?: Record<string, unknown> };
    };
    expect(update.$push?.boardAgenda).toMatchObject({
      type: "voting_structure_change",
      superShareMultiplier: 5,
    });
  });

  it("proposes removal of WVR with a null multiplier", async () => {
    await mockBoard({ superShareMultiplier: 5 });
    const response = await post({
      action: "propose_agenda",
      type: "voting_structure_change",
      title: "Remove WVR",
      description: "Return to single-class voting",
      superShareMultiplier: null,
    });
    expect(response.status).toBe(200);
    const update = db.collectionMocks.corporations!.updateOne.mock.calls.at(-1)?.[1] as {
      $push?: { boardAgenda?: Record<string, unknown> };
    };
    expect(update.$push?.boardAgenda).toMatchObject({
      type: "voting_structure_change",
      superShareMultiplier: null,
    });
  });

  it("rejects a WVR proposal that matches the current structure", async () => {
    await mockBoard({ superShareMultiplier: 5 });
    const response = await post({
      action: "propose_agenda",
      type: "voting_structure_change",
      title: "Same WVR",
      description: "No change",
      superShareMultiplier: 5,
    });
    expect(response.status).toBe(400);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("rejects WVR proposals when a class consent vote is already open", async () => {
    await mockBoard({
      votingStructureConsent: {
        agendaId: "agenda-1",
        targetMultiplier: 5,
        targetClass: "common",
        openedTurn: 5,
        votes: {},
      },
    });
    const response = await post({
      action: "propose_agenda",
      type: "voting_structure_change",
      title: "Change WVR",
      description: "Change multiplier",
      superShareMultiplier: 7,
    });
    expect(response.status).toBe(409);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("records class consent votes only for holders in the affected class", async () => {
    await mockBoard(
      {
        superShareMultiplier: 5,
        shareholders: [
          { characterId: holder, shares: 100, superShares: 100 },
          { characterId: director, shares: 200, superShares: 0 },
        ],
        votingStructureConsent: {
          agendaId: "agenda-1",
          targetMultiplier: null,
          targetClass: "weighted",
          openedTurn: 5,
          votes: {},
        },
      },
      holder
    );
    const response = await post({ action: "vote_structure_consent", vote: "yes" });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      { _id: corpId },
      {
        $set: expect.objectContaining({
          [`votingStructureConsent.votes.${holder.toHexString()}`]: "yes",
        }),
      }
    );
  });

  it("rejects a common shareholder voting on a weighted class consent", async () => {
    await mockBoard(
      {
        superShareMultiplier: 5,
        shareholders: [
          { characterId: holder, shares: 100, superShares: 0 },
          { characterId: director, shares: 200, superShares: 200 },
        ],
        votingStructureConsent: {
          agendaId: "agenda-1",
          targetMultiplier: null,
          targetClass: "weighted",
          openedTurn: 5,
          votes: {},
        },
      },
      holder
    );
    const response = await post({ action: "vote_structure_consent", vote: "yes" });
    expect(response.status).toBe(403);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });
});

describe("board vote timing and removal votes", () => {
  const otherDirector = new ObjectId();

  it("stores the proposer name and seat on a new agenda item", async () => {
    await mockBoard({});
    const response = await post({
      action: "propose_agenda",
      type: "policy_change",
      title: "Test proposal",
      description: "Test description",
    });
    expect(response.status).toBe(200);
    const update = db.collectionMocks.corporations!.updateOne.mock.calls.at(-1)?.[1] as {
      $push?: { boardAgenda?: Record<string, unknown> };
    };
    expect(update.$push?.boardAgenda).toMatchObject({
      proposedBy: director.toHexString(),
      proposedByName: "Actor",
      proposedBySeat: 0,
    });
  });

  it("opens a chair vote window on the first vote and keeps it across later votes", async () => {
    await mockBoard({
      boardChairSeat: null,
      boardChairVotes: {},
      boardChairVoteOpenedTurn: null,
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: director,
          directorName: "Actor",
          termStartTurn: 0,
          termEndTurn: 20,
        },
      ],
    });
    let response = await post({ action: "elect_chair", seat: 0 });
    expect(response.status).toBe(200);
    let update = db.collectionMocks.corporations!.updateOne.mock.calls.at(-1)?.[1] as {
      $set?: Record<string, unknown>;
    };
    expect(update.$set?.boardChairVoteOpenedTurn).toBe(5);

    await mockBoard({
      boardChairSeat: null,
      boardChairVotes: { [director.toHexString()]: 0 },
      boardChairVoteOpenedTurn: 2,
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: director,
          directorName: "Actor",
          termStartTurn: 0,
          termEndTurn: 20,
        },
      ],
    });
    response = await post({ action: "elect_chair", seat: 0 });
    expect(response.status).toBe(200);
    update = db.collectionMocks.corporations!.updateOne.mock.calls.at(-1)?.[1] as {
      $set?: Record<string, unknown>;
    };
    expect(update.$set?.boardChairVoteOpenedTurn).toBe(2);
  });

  it("allows only the board chair or CEO to open a removal vote", async () => {
    await mockBoard({
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: director,
          directorName: "Actor",
          termStartTurn: 0,
          termEndTurn: 20,
        },
        {
          seat: 1,
          directorCharacterId: otherDirector,
          directorName: "Target",
          termStartTurn: 0,
          termEndTurn: 20,
        },
      ],
    });
    const response = await post({ action: "petition_recall", seat: 1 });
    expect(response.status).toBe(403);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("lets the board chair open a removal vote and starts the shared 24-turn cooldown", async () => {
    await mockBoard({
      boardChairSeat: 0,
      boardChairTermEndTurn: 100,
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: director,
          directorName: "Actor",
          termStartTurn: 0,
          termEndTurn: 20,
        },
        {
          seat: 1,
          directorCharacterId: otherDirector,
          directorName: "Target",
          termStartTurn: 0,
          termEndTurn: 20,
        },
      ],
    });
    const response = await post({ action: "petition_recall", seat: 1 });
    expect(response.status).toBe(200);
    const update = db.collectionMocks.corporations!.updateOne.mock.calls.at(-1)?.[1] as {
      $set?: Record<string, unknown>;
    };
    expect(update.$set).toMatchObject({
      boardRecallVotes: {},
      boardRecallVoteSeat: 1,
      boardRecallVoteOpenedTurn: 5,
      boardRecallVoteOpenedByName: "Actor",
      boardRecallVoteOpenedBySeat: 0,
      boardRecallCooldownUntilTurn: 29,
    });
  });

  it("lets a CEO open a removal vote while off cooldown", async () => {
    await mockBoard({
      ceoId: director,
      ceoVacant: false,
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: otherDirector,
          directorName: "Target",
          termStartTurn: 0,
          termEndTurn: 20,
        },
      ],
    });
    const response = await post({ action: "petition_recall", seat: 0 });
    expect(response.status).toBe(200);
    const update = db.collectionMocks.corporations!.updateOne.mock.calls.at(-1)?.[1] as {
      $set?: Record<string, unknown>;
    };
    expect(update.$set).toMatchObject({
      boardRecallVoteSeat: 0,
      boardRecallVoteOpenedTurn: 5,
      boardRecallCooldownUntilTurn: 29,
    });
  });

  it("applies the same cooldown to the CEO after the chair opens a vote", async () => {
    await mockBoard({
      ceoId: director,
      ceoVacant: false,
      boardRecallCooldownUntilTurn: 29,
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: otherDirector,
          directorName: "Target",
          termStartTurn: 0,
          termEndTurn: 20,
        },
      ],
    });
    const response = await post({ action: "petition_recall", seat: 0 });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("24");
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("records a share-weighted removal vote only for the open seat", async () => {
    await mockBoard(
      {
        shareholders: [{ characterId: holder, shares: 100 }],
        boardRecallVoteSeat: 0,
        boardRecallVoteOpenedTurn: 5,
        boardRecallVotes: {},
        boardOfDirectors: [
          {
            seat: 0,
            directorCharacterId: director,
            directorName: "Actor",
            termStartTurn: 0,
            termEndTurn: 20,
          },
        ],
      },
      holder
    );
    const response = await post({ action: "vote_recall", seat: 0, vote: "yes" });
    expect(response.status).toBe(200);
    const update = db.collectionMocks.corporations!.updateOne.mock.calls.at(-1)?.[1] as {
      $set?: Record<string, unknown>;
    };
    expect(update.$set?.[`boardRecallVotes.0.${holder.toHexString()}`]).toBe("yes");
  });

  it("rejects a removal vote for a seat with no open vote", async () => {
    await mockBoard(
      {
        shareholders: [{ characterId: holder, shares: 100 }],
        boardRecallVoteSeat: null,
        boardRecallVotes: {},
        boardOfDirectors: [
          {
            seat: 0,
            directorCharacterId: director,
            directorName: "Actor",
            termStartTurn: 0,
            termEndTurn: 20,
          },
        ],
      },
      holder
    );
    const response = await post({ action: "vote_recall", seat: 0, vote: "yes" });
    expect(response.status).toBe(400);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });
});
