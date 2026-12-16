import { ObjectId, type Db } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stores = vi.hoisted(() => ({
  cabinet: { findOne: vi.fn(), updateOne: vi.fn() },
  corporations: { findOne: vi.fn() },
  seats: { findOne: vi.fn(), updateOne: vi.fn() },
  cases: { findOne: vi.fn(), insertOne: vi.fn(), updateOne: vi.fn() },
}));
vi.mock("@/lib/db/sessionDb", () => ({ boundSession: () => ({}) }));
vi.mock("@/lib/db/repositories/cabinetMembers", () => ({
  cabinetMembersCollection: () => stores.cabinet,
}));
vi.mock("@/lib/db/repositories/corporations", () => ({
  corporationsCollection: () => stores.corporations,
}));
vi.mock("@/lib/db/repositories/supremeCourtSeats", () => ({
  supremeCourtSeatsCollection: () => stores.seats,
}));
vi.mock("@/lib/db/repositories/antitrustCourtCases", () => ({
  antitrustCourtCasesCollection: () => stores.cases,
}));
import { fileAntitrustCourtCase, voteOnAntitrustCourtCase } from "./commands";

const db = {} as Db;
const characterId = new ObjectId();
const respondentId = new ObjectId();
const targetId = new ObjectId();
const caseId = new ObjectId();

beforeEach(() => {
  vi.resetAllMocks();
  stores.cabinet.findOne.mockResolvedValue({ _id: new ObjectId() });
  stores.cabinet.updateOne.mockResolvedValue({ matchedCount: 1 });
  stores.corporations.findOne
    .mockResolvedValueOnce({ _id: respondentId, name: "Parent" })
    .mockResolvedValueOnce({
      _id: targetId,
      name: "Child",
      shareholders: [{ corporationId: respondentId, shares: 1 }],
    });
  stores.cases.findOne.mockResolvedValue(null);
  stores.seats.updateOne.mockResolvedValue({ matchedCount: 1 });
});

describe("court antitrust commands", () => {
  it("files only a verified holding and fences the Attorney General seat", async () => {
    const result = await fileAntitrustCourtCase(db, {
      characterId,
      respondentId,
      targetId,
      turn: 20,
    });
    expect(result).toEqual({ ok: true });
    expect(stores.cabinet.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ characterId }),
      { $inc: { antitrustFilingRevision: 1 } }
    );
    expect(stores.cases.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({ respondentId, targetId, openedTurn: 20, decideByTurn: 32 })
    );
  });

  it("refuses an unauthorized filer and a duplicate case", async () => {
    stores.cabinet.findOne.mockResolvedValueOnce(null);
    expect(
      await fileAntitrustCourtCase(db, { characterId, respondentId, targetId, turn: 20 })
    ).toMatchObject({ status: 403 });
    stores.cases.findOne.mockResolvedValueOnce({ _id: caseId });
    expect(
      await fileAntitrustCourtCase(db, { characterId, respondentId, targetId, turn: 20 })
    ).toMatchObject({ status: 409 });
    expect(stores.cases.insertOne).not.toHaveBeenCalled();
  });

  it("pins a player's vote to their current tenure and closes on time", async () => {
    const seatedAt = new Date("2026-01-01T00:00:00.000Z");
    stores.seats.findOne.mockResolvedValue({ _id: new ObjectId(), seatNumber: 2, seatedAt });
    stores.cases.findOne.mockResolvedValue({ _id: caseId, openedTurn: 20 });
    stores.cases.updateOne.mockResolvedValue({ matchedCount: 1 });
    expect(
      await voteOnAntitrustCourtCase(db, { characterId, caseId, turn: 31, vote: "order" })
    ).toEqual({ ok: true });
    expect(stores.cases.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ decideByTurn: { $gt: 31 } }),
      expect.objectContaining({
        $set: expect.objectContaining({
          "votes.2": { characterId, tenureId: seatedAt.toISOString(), vote: "order" },
        }),
      })
    );
    expect(
      await voteOnAntitrustCourtCase(db, { characterId, caseId, turn: 32, vote: "order" })
    ).toMatchObject({ status: 409 });
  });

  it("refuses the ballot if the seat changes during the transaction", async () => {
    stores.seats.findOne.mockResolvedValue({
      _id: new ObjectId(),
      seatNumber: 2,
      seatedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    stores.cases.findOne.mockResolvedValue({ _id: caseId, openedTurn: 20 });
    stores.seats.updateOne.mockResolvedValue({ matchedCount: 0 });
    expect(
      await voteOnAntitrustCourtCase(db, { characterId, caseId, turn: 21, vote: "order" })
    ).toMatchObject({ status: 409 });
    expect(stores.cases.updateOne).not.toHaveBeenCalled();
  });
});
