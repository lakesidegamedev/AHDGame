import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuth: vi.fn(),
  requireAuthWithCharacter: vi.fn(),
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({ resolveCorporation: vi.fn() }));
vi.mock("@/lib/gameState", () => ({
  getGameState: vi.fn().mockResolvedValue({ currentTurn: 532 }),
}));
vi.mock("@/lib/corporations/validateOperatingBudgets", () => ({
  validateOperatingBudgets: vi.fn(),
}));
vi.mock("@/lib/corporations/ceoSalaryVote", () => ({
  evaluateCeoSalaryVote: vi.fn(),
  openCeoSalaryVote: vi.fn(),
}));

const director = new ObjectId();
const corpId = new ObjectId();
const db = createMockDb();
async function submit(salary: number) {
  const { POST } = await import("./route");
  return POST(
    new Request("http://localhost/board", {
      method: "POST",
      body: JSON.stringify({ action: "approve_ceo_compensation", salary }),
      headers: { "content-type": "application/json" },
    }),
    { params: Promise.resolve({ id: String(corpId) }) }
  );
}

describe("board salary approval", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { character: { _id: director } },
    } as never);
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corpId,
        boardOfDirectors: [{ seat: 0, directorCharacterId: director, directorName: "Chair" }],
        boardChairSeat: 0,
        boardChairTermEndTurn: 600,
        ceoSalary: 0,
      },
    } as never);
    const { validateOperatingBudgets } =
      await import("@/lib/corporations/validateOperatingBudgets");
    vi.mocked(validateOperatingBudgets).mockResolvedValue(null);
    const { evaluateCeoSalaryVote } = await import("@/lib/corporations/ceoSalaryVote");
    vi.mocked(evaluateCeoSalaryVote).mockResolvedValue({ required: false } as never);
    db.collection("corporations");
  });
  it("sets the salary used for payments", async () => {
    expect((await submit(5000)).status).toBe(200);
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      { _id: corpId },
      { $set: expect.objectContaining({ ceoSalary: 5000 }) }
    );
  });
  it("does not set salary when the budget gate rejects it", async () => {
    const { validateOperatingBudgets } =
      await import("@/lib/corporations/validateOperatingBudgets");
    vi.mocked(validateOperatingBudgets).mockResolvedValue(
      new Response("over cap", { status: 400 }) as never
    );
    expect((await submit(5000)).status).toBe(400);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });
  it("rejects a seated director who is not the board chair", async () => {
    const other = new ObjectId();
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { character: { _id: other } },
    } as never);
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corpId,
        boardOfDirectors: [
          { seat: 0, directorCharacterId: director, directorName: "Chair" },
          { seat: 1, directorCharacterId: other, directorName: "Other" },
        ],
        boardChairSeat: 0,
        boardChairTermEndTurn: 600,
        ceoSalary: 0,
      },
    } as never);
    expect((await submit(5000)).status).toBe(403);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });
  it("opens a vote without changing salary when required", async () => {
    const { evaluateCeoSalaryVote, openCeoSalaryVote } =
      await import("@/lib/corporations/ceoSalaryVote");
    vi.mocked(evaluateCeoSalaryVote).mockResolvedValue({ required: true } as never);
    vi.mocked(openCeoSalaryVote).mockResolvedValue({ ok: true });
    expect((await submit(5000)).status).toBe(200);
    expect(openCeoSalaryVote).toHaveBeenCalledOnce();
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });
});
