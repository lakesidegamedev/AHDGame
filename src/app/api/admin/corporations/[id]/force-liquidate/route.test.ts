import { beforeEach, describe, it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
const h = vi.hoisted(() => ({
  original: {},
  economic: {},
  locked: {},
  execute: vi.fn(),
  fence: vi.fn(),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: async () => h.original }));
vi.mock("@/lib/api/requireAdmin", () => ({ requireAdmin: async () => ({ ok: true }) }));
vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({
  withAtomicEconomicCommand: (_db: unknown, work: (db: unknown) => unknown) => h.fence(work),
}));
vi.mock("@/lib/db/repositories/corporations", () => ({
  corporationsCollection: () => ({
    findOne: async () => ({ _id: new ObjectId(), name: "Estate" }),
  }),
}));
vi.mock("@/lib/corporations/settlementLock", () => ({
  withCorporationSettlementLock: vi.fn(
    async (
      db: unknown,
      _id: unknown,
      _field: unknown,
      _now: unknown,
      work: (db: unknown) => unknown
    ) => {
      expect(db).toBe(h.economic);
      return work(h.locked);
    }
  ),
}));
vi.mock("@/lib/bonds/executeCorporationBondDefaultDissolution", () => ({
  executeCorporationBondDefaultDissolution: h.execute,
}));
import { POST } from "./route";
describe("admin liquidation transaction transport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.fence.mockImplementation((work) => work(h.economic));
    h.execute.mockResolvedValue({
      bondRecoveryPool: 0,
      shareholderPool: 0,
      shareholderPayouts: [],
    });
  });
  const request = () =>
    new Request("http://localhost/admin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
  it("passes the locked transaction DB through the shared executor", async () => {
    expect(
      (await POST(request(), { params: Promise.resolve({ id: new ObjectId().toHexString() }) }))
        .status
    ).toBe(200);
    expect(h.execute.mock.calls[0][0]).toBe(h.locked);
  });
  it("does not start liquidation when turn admission refuses", async () => {
    h.fence.mockResolvedValue(new Response(null, { status: 409 }));
    expect(
      (await POST(request(), { params: Promise.resolve({ id: new ObjectId().toHexString() }) }))
        .status
    ).toBe(409);
    expect(h.execute).not.toHaveBeenCalled();
  });
});
