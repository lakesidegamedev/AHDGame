import { expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { getDb } from "@/lib/mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { GET, POST } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({ checkRateLimit: () => ({ ok: true }) }));

it("blocks salary changes during a corporation-action pause and keeps the demand readable", async () => {
  const db = createInMemoryDb();
  const corpId = new ObjectId();
  const userId = new ObjectId();
  const ceoId = new ObjectId();
  const demand = { amount: 125, turn: 8, level: "normal" };
  db.seed("corporations", [
    {
      _id: corpId,
      userId,
      ceoId,
      ceoType: "npp",
      ceoSalary: 100,
      ceoPay: { ceoId, appointedTurn: 1, nextReviewTurn: 12, demand },
    },
  ]);
  db.seed("gameState", [{ _id: "current", currentTurn: 10, corporationActionsPaused: true }]);
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: userId.toHexString() },
  } as never);

  const url = "http://localhost/api/corporations/ceo-pay";
  const context = { params: Promise.resolve({ id: corpId.toHexString() }) };
  const response = await POST(
    new Request(url, {
      method: "POST",
      body: JSON.stringify({ action: "accept" }),
    }),
    context
  );
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({
    error: "Corporation actions are currently paused by an admin",
  });
  expect(db.collection("corporations").docs[0]).toMatchObject({
    ceoSalary: 100,
    ceoPay: { demand },
  });

  const view = await GET(new Request(url), context);
  expect(view.status).toBe(200);
  expect(await view.json()).toMatchObject({ ceoPay: { salary: 100, demand } });
});
