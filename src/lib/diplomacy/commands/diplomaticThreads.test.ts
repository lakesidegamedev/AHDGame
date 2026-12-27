import { describe, expect, it, vi, beforeEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

const { imposeEmbargoMock, createSystemNewsPostMock, logWireEventMock } = vi.hoisted(() => ({
  imposeEmbargoMock: vi.fn(),
  createSystemNewsPostMock: vi.fn(),
  logWireEventMock: vi.fn(),
}));

vi.mock("@/lib/trade/commands/embargoCommands", () => ({
  imposeEmbargo: (...args: unknown[]) => imposeEmbargoMock(...args),
  liftEmbargo: vi.fn(),
}));
vi.mock("@/lib/news", () => ({
  createSystemNewsPost: (...args: unknown[]) => createSystemNewsPostMock(...args),
}));
vi.mock("@/lib/wireEvent", () => ({
  logWireEvent: (...args: unknown[]) => logWireEventMock(...args),
}));

import { processExpiredUltimatums } from "./diplomaticThreads";

describe("processExpiredUltimatums", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
  });

  it("auto-fires an expired embargo ultimatum atomically and updates standing", async () => {
    const threadId = new ObjectId();
    const actorId = new ObjectId();
    const ultimatum = {
      _id: threadId,
      fromCountry: "US",
      toCountry: "RU",
      createdByActorId: actorId.toString(),
      intent: "ultimatum",
      subject: "End border pressure",
      body: "Comply or face embargo.",
      status: "open",
      deadlineTurn: 20,
      ultimatumConsequence: { kind: "embargo_all", durationTurns: 36 },
    };

    const threadsCol = db.collection("diplomaticThreads");
    threadsCol.find().toArray.mockResolvedValue([ultimatum]);
    threadsCol.findOneAndUpdate = vi.fn().mockResolvedValue(ultimatum);
    threadsCol.updateOne.mockResolvedValue({ modifiedCount: 1 });
    threadsCol.updateMany.mockResolvedValue({ modifiedCount: 0 });
    db.collection("bilateralPacts").updateMany.mockResolvedValue({ modifiedCount: 0 });
    db.collection("bilateralStanding").findOne.mockResolvedValue({ score: 0 });
    db.collection("bilateralStanding").updateOne.mockResolvedValue({ modifiedCount: 1 });
    imposeEmbargoMock.mockResolvedValue({ ok: true, embargoId: new ObjectId() });

    const res = await processExpiredUltimatums(db as unknown as Db, 20);
    expect(res.ultimatumsFired).toBe(1);
    expect(imposeEmbargoMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        sourceCountry: "US",
        targetCountry: "RU",
        commodity: "all",
        durationTurns: 36,
      })
    );
    expect(logWireEventMock).toHaveBeenCalledTimes(1);
    expect(createSystemNewsPostMock).toHaveBeenCalledTimes(1);
  });
});
