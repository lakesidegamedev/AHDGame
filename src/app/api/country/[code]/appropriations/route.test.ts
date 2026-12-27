import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  auth: vi.fn(),
  load: vi.fn(),
  region: vi.fn(),
  sponsors: vi.fn(),
}));
vi.mock("@/lib/appropriations/config", () => ({ appropriationsStartTurn: mocks.start }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuth: mocks.auth }));
vi.mock("@/lib/appropriations/service", () => ({
  loadSupplyDocket: mocks.load,
  SupplyDocketUnavailable: class extends Error {},
}));
vi.mock("@/lib/appropriations/docketSponsors", () => ({
  docketSponsorsAndAuthority: mocks.sponsors,
}));
vi.mock("@/lib/db/repositories/states", () => ({
  statesCollection: () => ({ findOne: mocks.region }),
}));
vi.mock("@/lib/gameState", () => ({
  getGameState: async () => ({ currentTurn: 49, preset: "1991-default" }),
  getCachedGameStateCore: async () => ({ currentTurn: 49, preset: "1991-default" }),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
const request = (state = "") =>
  GET(new Request("https://game.test/api/country/us/appropriations" + state), {
    params: Promise.resolve({ code: "us" }),
  });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.start.mockReturnValue(1);
  mocks.auth.mockResolvedValue({ ok: true, user: { character: null } });
  mocks.sponsors.mockResolvedValue({ sponsors: [] });
  mocks.load.mockResolvedValue({
    status: "shutdown",
    periodStart: 49,
    nextPeriodStart: 97,
    fundedThrough: null,
    programs: [],
  });
});

describe("funding docket read", () => {
  it("hides a disabled world before serving any data", async () => {
    mocks.start.mockReturnValue(null);
    expect((await request()).status).toBe(404);
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it("requires authentication without exposing fiscal records", async () => {
    mocks.auth.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    expect((await request()).status).toBe(401);
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it("scopes local records and sponsor visibility to a real region", async () => {
    mocks.region.mockResolvedValue({ name: "Texas" });
    const res = await request("?state=TX");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("private");
    expect(mocks.load).toHaveBeenCalledWith({}, { countryId: "US", stateId: "TX" }, 49);
    expect(await res.json()).toMatchObject({
      scopeName: "Texas",
      sponsors: [],
      docket: { status: "shutdown" },
    });
    mocks.region.mockResolvedValue(null);
    expect((await request("?state=zzz")).status).toBe(404);
    expect(mocks.load).toHaveBeenCalledTimes(1);
  });
});
