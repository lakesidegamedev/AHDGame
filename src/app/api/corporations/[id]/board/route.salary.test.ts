import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuth: vi.fn(),
  requireAuthWithCharacter: vi.fn(),
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({ resolveCorporation: vi.fn() }));
vi.mock("@/lib/gameState", () => {
  const getGameState = vi.fn().mockResolvedValue({ currentTurn: 532 });
  return { getGameState, getGameStateCore: getGameState, getCachedGameStateCore: getGameState };
});
vi.mock("@/lib/corporations/validateOperatingBudgets", () => ({
  validateOperatingBudgets: vi.fn(),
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
  it("sets salary directly without a shareholder vote", async () => {
    expect((await submit(5000)).status).toBe(200);
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      { _id: corpId },
      { $set: expect.objectContaining({ ceoSalary: 5000 }) }
    );
  });
});

describe("board salary approval: owner-CEO of a single-owner private corporation (#2063)", () => {
  const owner = new ObjectId();
  const other = new ObjectId();

  function mockCorp(overrides: Record<string, unknown> = {}) {
    return {
      _id: corpId,
      isPrivate: true,
      publicFloat: 0,
      countryOwnerId: null,
      shareholders: [{ shares: 10_000 }],
      ceoId: owner,
      ceoVacant: false,
      boardOfDirectors: [{ seat: 0, directorCharacterId: owner, directorName: "Owner" }],
      boardChairSeat: null,
      ceoSalary: 0,
      ...overrides,
    };
  }

  async function setup(corp: Record<string, unknown>, actor: ObjectId) {
    vi.clearAllMocks();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { character: { _id: actor } },
    } as never);
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({ ok: true, corporation: corp } as never);
    const { validateOperatingBudgets } =
      await import("@/lib/corporations/validateOperatingBudgets");
    vi.mocked(validateOperatingBudgets).mockResolvedValue(null);
    db.collection("corporations");
  }

  it("lets the CEO of a 100%-private single-owner corporation set their own salary", async () => {
    await setup(mockCorp(), owner);
    expect((await submit(5000)).status).toBe(200);
    expect(db.collectionMocks.corporations!.updateOne).toHaveBeenCalledWith(
      { _id: corpId },
      { $set: expect.objectContaining({ ceoSalary: 5000 }) }
    );
  });

  it("refuses a non-CEO character on the same single-owner corporation", async () => {
    await setup(mockCorp(), other);
    expect((await submit(5000)).status).toBe(403);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("refuses the CEO of a multi-shareholder private corporation that has no chair yet", async () => {
    await setup(mockCorp({ shareholders: [{ shares: 6_000 }, { shares: 4_000 }] }), owner);
    expect((await submit(5000)).status).toBe(403);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });
});
