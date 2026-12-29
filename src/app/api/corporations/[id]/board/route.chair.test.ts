import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuth: vi.fn(),
  requireAuthWithCharacter: vi.fn(),
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({ resolveCorporation: vi.fn() }));
vi.mock("@/lib/corporations/ceoSalaryVote", () => ({
  evaluateCeoSalaryVote: vi.fn(),
  openCeoSalaryVote: vi.fn(),
}));
vi.mock("@/lib/corporations/validateOperatingBudgets", () => ({
  validateOperatingBudgets: vi.fn(),
}));
vi.mock("@/lib/gameState", () => {
  const getGameState = vi.fn().mockResolvedValue({ currentTurn: 532 });
  return { getGameState, getGameStateCore: getGameState, getCachedGameStateCore: getGameState };
});

const voter = new ObjectId();
const corpId = new ObjectId();
const db = createMockDb();

function makeCorporation(overrides: Record<string, unknown> = {}) {
  return {
    _id: corpId,
    boardOfDirectors: [
      { seat: 0, directorCharacterId: voter, directorName: "Avery Lane" },
      { seat: 1, directorCharacterId: new ObjectId(), directorName: "Marcus Sterling" },
    ],
    boardChairSeat: null,
    boardChairTermEndTurn: null,
    ...overrides,
  };
}

async function voteChair(seat: number) {
  const { POST } = await import("./route");
  return POST(
    new Request("http://localhost/board", {
      method: "POST",
      body: JSON.stringify({ action: "elect_chair", seat }),
      headers: { "content-type": "application/json" },
    }),
    { params: Promise.resolve({ id: String(corpId) }) }
  );
}

describe("board chair vote", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { character: { _id: voter, name: "Avery Lane" } },
    } as never);
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: makeCorporation(),
    } as never);
    db.collection("corporations");
  });

  it("records a seated director vote for the next turn", async () => {
    expect((await voteChair(1)).status).toBe(200);
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      { _id: corpId },
      {
        $set: expect.objectContaining({
          [`boardChairVotes.${voter.toString()}`]: 1,
        }),
      }
    );
  });

  it("rejects a vote while a chair term is running", async () => {
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: makeCorporation({ boardChairSeat: 0, boardChairTermEndTurn: 600 }),
    } as never);
    expect((await voteChair(1)).status).toBe(400);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("tells a sole seated director their chair vote settles at the next turn", async () => {
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: makeCorporation({
        boardOfDirectors: [{ seat: 0, directorCharacterId: voter, directorName: "Avery Lane" }],
      }),
    } as never);
    const response = await voteChair(0);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { message: string };
    expect(body.message).toContain("only seated director");
    expect(body.message).toContain("next turn");
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      { _id: corpId },
      {
        $set: expect.objectContaining({
          [`boardChairVotes.${voter.toString()}`]: 0,
        }),
      }
    );
  });

  it("rejects a voter who does not hold a seat", async () => {
    const outsider = new ObjectId();
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { character: { _id: outsider, name: "Outsider" } },
    } as never);
    expect((await voteChair(1)).status).toBe(403);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });
});
