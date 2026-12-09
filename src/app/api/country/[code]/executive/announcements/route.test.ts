import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireHumanSessionWithCharacter: vi.fn(),
  getDb: vi.fn(),
  canAnnounce: vi.fn(),
  sendAnnouncement: vi.fn(),
}));

vi.mock("@/lib/api/requireAuth", () => ({
  requireHumanSessionWithCharacter: mocks.requireHumanSessionWithCharacter,
}));
vi.mock("@/lib/mongodb", () => ({
  getDb: mocks.getDb,
}));
vi.mock("@/lib/executive/announcements/send", () => ({
  canAnnounce: mocks.canAnnounce,
  sendAnnouncement: mocks.sendAnnouncement,
}));

import { GET, POST } from "./route";

const characterId = new ObjectId();

function makeRequest(method: "GET" | "POST", body?: Record<string, unknown>) {
  return new Request("http://localhost:3000/api/country/us/executive/announcements", {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

describe("GET/POST /api/country/[code]/executive/announcements", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDb.mockResolvedValue({ name: "db" });
    mocks.requireHumanSessionWithCharacter.mockResolvedValue({
      ok: true,
      user: {
        userId: new ObjectId().toString(),
        hasCharacter: true,
        character: { _id: characterId, countryId: "US" },
      },
    });
  });

  it("rejects invalid country codes with 400", async () => {
    const res = await GET(makeRequest("GET"), { params: Promise.resolve({ code: "zz" }) });
    expect(res.status).toBe(400);
  });

  it("rejects unauthenticated callers", async () => {
    mocks.requireHumanSessionWithCharacter.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET(makeRequest("GET"), { params: Promise.resolve({ code: "us" }) });
    expect(res.status).toBe(401);
  });

  it("rejects characters from another country with 403", async () => {
    const res = await GET(makeRequest("GET"), { params: Promise.resolve({ code: "uk" }) });
    expect(res.status).toBe(403);
  });

  it("returns whether the caller is allowed on GET with no-store cache header", async () => {
    mocks.canAnnounce.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    const leaderRes = await GET(makeRequest("GET"), { params: Promise.resolve({ code: "us" }) });
    expect(leaderRes.status).toBe(200);
    expect(leaderRes.headers.get("Cache-Control")).toBe("no-store");
    expect(await leaderRes.json()).toEqual({ allowed: true });

    const otherRes = await GET(makeRequest("GET"), { params: Promise.resolve({ code: "us" }) });
    expect(otherRes.status).toBe(200);
    expect(await otherRes.json()).toEqual({ allowed: false });
  });

  it("returns 403 on POST when the caller is not the head of government", async () => {
    mocks.sendAnnouncement.mockResolvedValue("forbidden");
    const res = await POST(makeRequest("POST", { title: "Update", message: "Body" }), {
      params: Promise.resolve({ code: "us" }),
    });
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toContain("head of government");
  });

  it("returns 429 on cooldown and 200 when sent", async () => {
    mocks.sendAnnouncement.mockResolvedValueOnce("cooldown").mockResolvedValueOnce("sent");

    const cooldownRes = await POST(makeRequest("POST", { title: "Update", message: "Body" }), {
      params: Promise.resolve({ code: "us" }),
    });
    expect(cooldownRes.status).toBe(429);

    const okRes = await POST(makeRequest("POST", { title: "Update", message: "Body" }), {
      params: Promise.resolve({ code: "us" }),
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ ok: true });
  });
});
