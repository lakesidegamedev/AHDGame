import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn(),
}));

let f: ReturnType<typeof createTransactionalMemoryDb>;
const id = new ObjectId(),
  ceoId = new ObjectId(),
  userId = new ObjectId(),
  proposalId = new ObjectId().toHexString();
const corp = {
  _id: id,
  ceoId,
  userId,
  ceoType: "character",
  autopilot: { enabledTurn: 1, proposals: { found: { id: proposalId } } },
};
const req = () =>
  new Request("http://localhost", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "found", id: proposalId }),
  });
const context = { params: Promise.resolve({ id: "1" }) };
beforeEach(async () => {
  vi.clearAllMocks();
  f = createTransactionalMemoryDb();
  f.memory.seed("gameState", [{ _id: "current", currentTurn: 10, isProcessing: false }]);
  f.memory.seed("corporations", [corp]);
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(f.db);
  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: userId.toString() },
  } as never);
  const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({ ok: true, corporation: corp } as never);
  vi.mocked(requireCeo).mockReturnValue(null);
});
describe("reject autopilot proposal", () => {
  it("consumes the exact proposal once", async () => {
    const { DELETE } = await import("./route");
    const responses = await Promise.all([DELETE(req(), context), DELETE(req(), context)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
  });
  it("does not consume while a turn is running or after the CEO changes", async () => {
    const { DELETE } = await import("./route");
    await f.memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { processingTargetTurn: 11 } });
    expect((await DELETE(req(), context)).status).toBe(409);
    await f.memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { isProcessing: true, processingTargetTurn: null } });
    expect((await DELETE(req(), context)).status).toBe(409);
    await f.memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { isProcessing: false } });
    await f.memory
      .collection("corporations")
      .updateOne({ _id: id }, { $set: { ceoId: new ObjectId() } });
    expect((await DELETE(req(), context)).status).toBe(409);
  });
});
