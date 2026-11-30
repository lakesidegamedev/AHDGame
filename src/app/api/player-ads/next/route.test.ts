import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { GET } from "./route";
import { POST } from "../[id]/hide/route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));

const first = new ObjectId(),
  second = new ObjectId(),
  alice = new ObjectId(),
  bob = new ObjectId();
let db: ReturnType<typeof createInMemoryDb>;
const hide = (id: string) =>
  POST(new Request("http://localhost/hide", { method: "POST" }), {
    params: Promise.resolve({ id }),
  });
const auth = (id: ObjectId) => {
  vi.mocked(getAuthUser).mockResolvedValue({ userId: id.toString() } as never);
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: id.toString() },
  } as never);
};

beforeEach(() => {
  vi.clearAllMocks();
  db = createInMemoryDb();
  db.seed("users", [{ _id: alice }, { _id: bob }]);
  db.seed("playerBannerAds", [
    {
      _id: first,
      imageUrl: "https://example.com/a.png",
      characterName: "A",
      isActive: true,
      moderationStatus: "approved",
      viewCount: 0,
    },
    {
      _id: second,
      imageUrl: "https://example.com/b.png",
      characterName: "B",
      isActive: true,
      moderationStatus: "approved",
      viewCount: 1,
    },
  ]);
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
});

describe("personal banner hides", () => {
  it("hides one ad idempotently for the account without affecting another viewer or ad data", async () => {
    auth(alice);
    expect((await (await GET()).json()).ad._id).toBe(first.toString());
    expect((await hide(first.toString())).status).toBe(200);
    expect((await hide(first.toString())).status).toBe(200);
    const user = await db.collection("users").findOne({ _id: alice });
    expect(user?.hiddenPlayerBannerAdIds).toEqual([first]);
    const selected = await GET();
    expect(selected.headers.get("cache-control")).toContain("private");
    expect(selected.headers.get("cache-control")).toContain("no-store");
    expect(selected.headers.get("vary")).toContain("Cookie");
    expect((await selected.json()).ad._id).toBe(second.toString());
    auth(bob);
    expect((await (await GET()).json()).ad._id).toBe(first.toString());
    expect(await db.collection("playerBannerAds").findOne({ _id: first })).toMatchObject({
      isActive: true,
      moderationStatus: "approved",
      viewCount: 0,
    });
  });
  it("returns no ad when every available ad is hidden", async () => {
    auth(alice);
    await hide(first.toString());
    await hide(second.toString());
    expect((await (await GET()).json()).ad).toBeNull();
  });
  it("keeps guest selection public but uncached and requires sign-in to hide", async () => {
    vi.mocked(getAuthUser).mockResolvedValue(null);
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: false,
      response: new Response(null, { status: 401 }) as never,
    });
    const response = await GET();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect((await response.json()).ad._id).toBe(first.toString());
    expect((await hide(first.toString())).status).toBe(401);
  });
  it("rejects invalid and nonexistent ad IDs", async () => {
    auth(alice);
    expect((await hide("invalid")).status).toBe(400);
    expect((await hide(new ObjectId().toString())).status).toBe(404);
    expect(
      (await db.collection("users").findOne({ _id: alice }))?.hiddenPlayerBannerAdIds
    ).toBeUndefined();
  });
  it("fails closed when an authenticated account no longer exists", async () => {
    auth(new ObjectId());
    expect((await GET()).status).toBe(401);
    expect((await hide(first.toString())).status).toBe(401);
  });
});
