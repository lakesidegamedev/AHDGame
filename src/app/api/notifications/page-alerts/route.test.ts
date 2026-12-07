import { ObjectId } from "mongodb";
import { expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { DELETE, PATCH } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));

function fixture() {
  const { db, memory } = createTransactionalMemoryDb();
  const userId = new ObjectId(),
    active = new ObjectId(),
    alt = new ObjectId(),
    bundled = new ObjectId();
  memory.seed("users", [
    { _id: userId, activeCharacterId: active, notificationBundleUserIds: [bundled] },
  ]);
  memory.seed(
    "characters",
    [active, alt].map((_id) => ({ _id, userId, countryId: "US", createdAt: new Date(0) }))
  );
  const base = {
    userId,
    read: false,
    type: "crisis",
    title: "Storm",
    message: "Review",
    createdAt: new Date(),
    metadata: { recipientCharacterId: active.toString() },
  };
  const rows = [
    base,
    { ...base },
    { ...base, userId: bundled },
    { ...base, metadata: { recipientCharacterId: alt.toString() } },
    { ...base, type: "world_event_offered" },
    { ...base, read: true },
  ].map((r) => ({ ...r, _id: new ObjectId() }));
  memory.seed("notifications", rows);
  vi.mocked(getDb).mockResolvedValue(db);
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: String(userId) },
  } as Awaited<ReturnType<typeof requireBasicAuth>>);
  return { memory, rows };
}

function request(method: "DELETE" | "PATCH", body: unknown) {
  const handler = method === "DELETE" ? DELETE : PATCH;
  return handler(
    new Request("http://localhost/api/notifications/page-alerts", {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

it("deletes only the selected eligible alert for this page and character, and supports retries", async () => {
  const { memory, rows } = fixture();
  const page = "/world/crises";
  expect((await request("DELETE", { page, ids: rows.map((r) => String(r._id)) })).status).toBe(400);
  expect((await request("DELETE", { id: String(rows[0]._id) })).status).toBe(400);
  for (const index of [2, 3, 4, 5, 0, 0])
    expect((await request("DELETE", { page, id: String(rows[index]._id) })).status).toBe(200);
  expect(memory.collection("notifications").docs.map((row) => String(row._id))).toEqual(
    rows.slice(1).map((row) => String(row._id))
  );
});

it("acknowledges listed, visible alerts across destinations when page is omitted", async () => {
  const { memory, rows } = fixture();
  const ids = rows.slice(1).map((row) => String(row._id));
  expect((await request("PATCH", { ids })).status).toBe(200);
  expect(memory.collection("notifications").docs.map((row) => row.read)).toEqual([
    false,
    true,
    false,
    false,
    true,
    true,
  ]);
});
