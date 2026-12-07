import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { GET } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuth: vi.fn() }));

describe("White House bills caching", () => {
  const request = new Request("http://localhost/api/whitehouse/bills");

  it("returns private no-store on enrolled bills", async () => {
    const db = createMockDb();
    const characterId = new ObjectId();
    db.collection("electedOfficials").findOne.mockResolvedValue({ characterId });
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { character: { _id: characterId } },
    } as never);
    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private, no-store");
  });

  it("returns private no-store on auth refusal", async () => {
    vi.mocked(requireAuth).mockResolvedValue({
      ok: false,
      response: new Response(null, { status: 401 }),
    } as never);
    const response = await GET(request);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("private, no-store");
  });
});
