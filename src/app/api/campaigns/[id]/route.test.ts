import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { GET as campaign } from "./route";
import { GET as mine } from "../mine/route";
import { GET as fieldOffices } from "./field-offices/route";
import { GET as strength } from "./campaign-strength/detail/route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUserWithCharacter: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/campaigns/queries/campaignQueries", () => ({
  getCampaignDetail: vi.fn().mockResolvedValue({}),
  getViewerCampaigns: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/campaigns/fieldOffices/queries", () => ({
  getFieldOfficeView: vi.fn().mockResolvedValue({}),
}));

describe("campaign read caching", () => {
  const request = new Request("http://localhost/api/campaigns");
  const params = { params: Promise.resolve({ id: new ObjectId().toString() }) };

  beforeEach(() => {
    const db = createMockDb();
    db.collection("campaigns").findOne.mockResolvedValue({ campaignStrength: 20 });
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    vi.mocked(requireBasicAuth).mockResolvedValue({ ok: true, user: {} } as never);
  });

  it.each([
    ["mine", () => mine()],
    ["campaign", () => campaign(request, params)],
    ["field offices", () => fieldOffices(request, params)],
    ["strength detail", () => strength(request, params)],
  ])("returns private no-store for %s", async (_name, read) => {
    const response = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private, no-store");
  });

  it("returns private no-store when strength detail refuses auth", async () => {
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: false,
      response: new Response(null, { status: 401 }),
    } as never);
    const response = await strength(request, params);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("private, no-store");
  });
});
