import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  requireAdmin: vi.fn(),
  cascadeCharacterDeletion: vi.fn(),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/api/requireAdmin", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/adminLog", () => ({ createAdminLog: vi.fn() }));
vi.mock("@/lib/account/cascadeCharacterDeletion", () => ({
  cascadeCharacterDeletion: mocks.cascadeCharacterDeletion,
}));

import { POST } from "./route";

describe("POST admin/users/delete", () => {
  beforeEach(() => vi.clearAllMocks());

  it("removes every character the account holds", async () => {
    const { memory, db } = createTransactionalMemoryDb();
    mocks.getDb.mockResolvedValue(db);
    mocks.requireAdmin.mockResolvedValue({
      ok: true,
      admin: { userId: new ObjectId().toHexString(), username: "admin" },
    });
    const userId = new ObjectId();
    const ids = [new ObjectId(), new ObjectId()];
    await memory.collection("users").insertOne({ _id: userId, username: "player", role: "player" });
    for (const [index, _id] of ids.entries())
      await memory.collection("characters").insertOne({ _id, userId, name: `Character ${index}` });

    const response = await POST(
      new Request("http://x", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: userId.toHexString() }),
      })
    );

    expect(response.status).toBe(200);
    expect(await memory.collection("characters").findOne({ userId })).toBeNull();
    expect(await memory.collection("users").findOne({ _id: userId })).toBeNull();
    const cleaned = mocks.cascadeCharacterDeletion.mock.calls.map((call) => String(call[1]));
    expect(cleaned.sort()).toEqual(ids.map(String).sort());
  });
});
