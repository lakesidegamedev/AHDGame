import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { DELETE } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({ checkRateLimit: () => ({ ok: true }) }));

describe("share order cancellation route", () => {
  const corporationId = new ObjectId();
  const otherCorporationId = new ObjectId();
  const orderId = new ObjectId();
  const userId = new ObjectId();
  const characterId = new ObjectId();
  let fixture: ReturnType<typeof createTransactionalMemoryDb>;

  beforeEach(async () => {
    fixture = createTransactionalMemoryDb();
    vi.mocked(getDb).mockResolvedValue(fixture.db);
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toHexString() },
    } as never);
    const { memory } = fixture;
    await memory.collection("corporations").insertMany([
      { _id: corporationId, sequentialId: 17 },
      { _id: otherCorporationId, sequentialId: 18 },
    ]);
    await memory.collection("users").insertOne({ _id: userId, activeCharacterId: characterId });
    await memory.collection("characters").insertOne({ _id: characterId, userId });
    await memory.collection("shareOrders").insertOne({
      _id: orderId,
      corporationId,
      characterId,
      type: "sell",
      status: "open",
      sharesRemaining: 3,
      escrowAmount: 0,
    });
  });

  function cancel(id: string) {
    return DELETE(new Request("https://example.com/api/orders", { method: "DELETE" }), {
      params: Promise.resolve({ id, orderId: orderId.toHexString() }),
    });
  }

  it.each(["18", otherCorporationId.toHexString()])(
    "returns 404 under a different corporation and leaves the order open",
    async (id) => {
      const response = await cancel(id);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: "Order not found" });
      expect(
        await fixture.memory.collection("shareOrders").findOne({ _id: orderId })
      ).toMatchObject({ status: "open" });
    }
  );

  it.each(["17", corporationId.toHexString()])(
    "cancels under the owning corporation",
    async (id) => {
      expect((await cancel(id)).status).toBe(200);
      expect(
        await fixture.memory.collection("shareOrders").findOne({ _id: orderId })
      ).toMatchObject({ status: "cancelled" });
    }
  );
});
