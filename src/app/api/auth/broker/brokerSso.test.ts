import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

const cookieJar = new Map<string, string>();
let mockDb: Db;

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { value: cookieJar.get(name)! } : undefined),
    set: (name: string, value: string) => {
      if (!value) cookieJar.delete(name);
      else cookieJar.set(name, value);
    },
  }),
  headers: async () => new Headers({ host: "world.ahousedividedgame.com" }),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: async () => mockDb }));

describe("broker SSO routes", () => {
  const savedEnv = { ...process.env };
  const adminId = new ObjectId().toHexString();
  const playerId = new ObjectId().toHexString();

  beforeEach(() => {
    cookieJar.clear();
    mockDb = createInMemoryDb() as unknown as Db;
    process.env.AHD_BROKER_SSO_ENABLED = "true";
    process.env.AHD_BROKER_ORIGIN = "https://auth.ahousedividedgame.com";
    process.env.AHD_BROKER_INTERNAL_URL = "http://lakeside-broker:8080";
    process.env.AHD_BROKER_INTERNAL_TOKEN = "broker-test-token-12345678901234567890";
    process.env.AHD_BROKER_ADMIN_USER_IDS = adminId;
    process.env.AHD_COOKIE_HOST_ONLY = "true";
    process.env.AHD_WORLD_ACCESS_GATE_ENABLED = "true";
    process.env.NEXT_PUBLIC_BASE_URL = "https://world.ahousedividedgame.com";
    process.env.AUTH_SECRET = "test-world-secret-12345678901234567890";
    vi.restoreAllMocks();
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    Object.assign(process.env, savedEnv);
  });

  it("redirects /login to broker with a host-only state cookie", async () => {
    const { GET } = await import("./login/route");
    const response = await GET(
      new Request(
        "https://world.ahousedividedgame.com/api/auth/broker/login?returnTo=/access%3Fcode%3DABC123"
      )
    );
    expect(response.status).toBe(307);
    const location = response.headers.get("location") ?? "";
    expect(location.startsWith("https://auth.ahousedividedgame.com/auth/ahd?return=")).toBe(true);
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("ahd-broker-state=");
    expect(setCookie.toLowerCase()).not.toContain("domain=");
  });

  it("redeems a valid callback, sets host-only cookies, and routes gated players to /access", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          identity: {
            provider: "ahd",
            id: playerId,
            username: "NewPlayer",
            email: "newplayer@example.com",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    cookieJar.set(
      "ahd-broker-state",
      JSON.stringify({ state: "valid-state", returnTo: "/access?code=WORLD-TEST-1234" })
    );

    const { GET } = await import("./callback/route");
    const response = await GET(
      new Request(
        "https://world.ahousedividedgame.com/api/auth/broker/callback?code=one-time&state=valid-state"
      )
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.headers.get("location")).toBe(
      "https://world.ahousedividedgame.com/access?code=WORLD-TEST-1234"
    );
    const cookies = response.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith("ahd-needs-world-access=1"))).toBe(true);
    for (const c of cookies) {
      expect(c.toLowerCase()).not.toContain("domain=");
    }
    const created = await mockDb.collection("users").findOne({ _id: new ObjectId(playerId) });
    expect(created?.username).toBe("newplayer");
    expect(created?.isAdmin).toBe(false);
  });

  it("promotes configured broker admin IDs and grants them an invite code", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          identity: {
            provider: "ahd",
            id: adminId,
            username: "OwnerAccount",
            email: "owner@example.com",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    cookieJar.set("ahd-broker-state", JSON.stringify({ state: "admin-state", returnTo: null }));

    const { GET } = await import("./callback/route");
    const response = await GET(
      new Request(
        "https://world.ahousedividedgame.com/api/auth/broker/callback?code=adm&state=admin-state"
      )
    );
    expect(response.headers.get("location")).toBe(
      "https://world.ahousedividedgame.com/create-character"
    );
    const saved = await mockDb.collection("users").findOne({ _id: new ObjectId(adminId) });
    expect(saved?.isAdmin).toBe(true);
    expect(saved?.role).toBe("admin");
    const invites = await mockDb
      .collection("worldAccessCodes")
      .find({ ownerUserId: adminId, kind: "invite" })
      .toArray();
    expect(invites).toHaveLength(1);
  });
});
