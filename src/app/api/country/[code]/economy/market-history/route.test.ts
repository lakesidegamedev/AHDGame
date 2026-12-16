import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ user: vi.fn(), enabled: vi.fn(), build: vi.fn(), db: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: mocks.user }));
vi.mock("@/lib/countryAccess", () => ({ getEnabledCountryIds: mocks.enabled }));
vi.mock("@/lib/mongodb", () => ({ getDb: mocks.db }));
vi.mock("@/lib/economy/queries/countryMarketHistory", () => ({
  buildCountryMarketHistory: mocks.build,
}));
import { GET } from "./route";
const params = (code: string) => ({ params: Promise.resolve({ code }) });
const request = (query = "") =>
  new Request(`http://localhost/api/country/us/economy/market-history${query}`);

describe("country market history route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user.mockResolvedValue(null);
    mocks.enabled.mockResolvedValue(["US"]);
    mocks.db.mockResolvedValue({});
    mocks.build.mockResolvedValue({ countryId: "US", exchange: "nyse", turns: 120, points: [] });
  });
  it("bounds the requested country and window using the existing market access gate", async () => {
    const response = await GET(request("?turns=120&until=123"), params("us"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.build).toHaveBeenCalledWith({}, "US", 120, 123);
  });
  it("does not load disabled countries for guests, while admins can view them", async () => {
    expect((await (await GET(request(), params("jp"))).json()).points).toEqual([]);
    expect(mocks.build).not.toHaveBeenCalled();
    mocks.user.mockResolvedValue({ isAdmin: true });
    await GET(request(), params("jp"));
    expect(mocks.build).toHaveBeenCalledWith({}, "JP", undefined, undefined);
  });
  it("rejects invalid countries", async () => {
    expect((await GET(request(), params("zz"))).status).toBe(400);
    expect(mocks.build).not.toHaveBeenCalled();
  });
});
