import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
vi.mock("@/lib/api/requireAuth", () => ({ requireAuth: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/db/partyLookup", () => ({ findPartyBySequentialId: vi.fn() }));

describe("caucus affiliations route", () => {
  it("rejects guests before looking up party or membership data", async () => {
    const { requireAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuth).mockResolvedValue({
      ok: false,
      response: new Response(null, { status: 401 }),
    } as never);
    const { getDb } = await import("@/lib/mongodb");
    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ code: "us", id: "7" }),
    });
    expect(response.status).toBe(401);
    expect(getDb).not.toHaveBeenCalled();
  });
  it("returns only current members of the requested party and does not cache the response", async () => {
    const db = createInMemoryDb();
    const caucusId = new ObjectId(),
      current = new ObjectId(),
      moved = new ObjectId();
    db.seed("caucuses", [
      {
        _id: caucusId,
        countryId: "US",
        partyId: "7",
        disbandedAt: null,
        slug: "reform",
        name: "Reform",
        color: "#123456",
      },
    ]);
    db.seed("characters", [
      { _id: current, countryId: "US", party: "7", factionId: caucusId },
      { _id: moved, countryId: "US", party: "8", factionId: caucusId },
    ]);
    db.seed("npps", []);
    db.seed(
      "caucusMemberships",
      [current, moved].map((id) => ({
        _id: new ObjectId(),
        countryId: "US",
        partyId: "7",
        status: "active",
        memberType: "character",
        memberId: id,
        caucusId,
      }))
    );
    const { requireAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuth).mockResolvedValue({ ok: true, user: {} } as never);
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);
    const { findPartyBySequentialId } = await import("@/lib/db/partyLookup");
    vi.mocked(findPartyBySequentialId).mockResolvedValue({ sequentialId: 7 } as never);
    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ code: "us", id: "7" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(Object.keys((await response.json()).affiliations)).toEqual([`character:${current}`]);
  });
});
