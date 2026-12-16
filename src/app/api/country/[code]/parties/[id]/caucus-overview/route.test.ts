import { beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn().mockResolvedValue({}) }));
vi.mock("@/lib/auth", () => ({ getAuthUserWithCharacter: vi.fn() }));
vi.mock("@/lib/db/partyLookup", () => ({
  findPartyBySequentialId: vi.fn().mockResolvedValue({ sequentialId: 7 }),
}));
vi.mock("@/lib/caucus/publicOverview", () => ({
  loadPublicCaucusOverview: vi.fn().mockResolvedValue({ caucuses: [], selected: null }),
}));
const params = Promise.resolve({ code: "us", id: "7" });
beforeEach(() => vi.clearAllMocks());
it.each([false, true])(
  "passes authenticated membership visibility %s and prevents caching",
  async (signedIn) => {
    const { getAuthUserWithCharacter } = await import("@/lib/auth");
    vi.mocked(getAuthUserWithCharacter).mockResolvedValue(
      signedIn ? ({ userId: "user" } as never) : null
    );
    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/caucus-overview?caucus=reform"), {
      params,
    });
    const { loadPublicCaucusOverview } = await import("@/lib/caucus/publicOverview");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(loadPublicCaucusOverview).toHaveBeenCalledWith({}, "US", "7", "reform", signedIn);
  }
);
