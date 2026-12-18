import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { checkRateLimit } from "@/lib/api/rateLimit";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { actOnBargainingCampaignAsUnion } from "@/lib/unions/commands/bargaining";
import { PATCH } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/db/characterLookup", () => ({ getCharacterByUserId: vi.fn() }));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn() }));
vi.mock("@/lib/unions/commands/bargaining", () => ({ actOnBargainingCampaignAsUnion: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(),
  rateLimitResponse: vi.fn(),
}));

const unionId = new ObjectId().toString();
const campaignA = new ObjectId().toString();
const campaignB = new ObjectId().toString();
const character = { _id: new ObjectId() };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockResolvedValue(createMockDb() as never);
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: "user-1" },
  } as never);
  vi.mocked(checkRateLimit).mockReturnValue({ ok: true } as never);
  vi.mocked(getCharacterByUserId).mockResolvedValue(character as never);
  vi.mocked(getCurrentTurn).mockResolvedValue(80);
  vi.mocked(actOnBargainingCampaignAsUnion).mockResolvedValue({ ok: true, status: 200 });
});

function request(body: unknown): Request {
  return new Request(`http://localhost/api/unions/${unionId}/bargaining/batch`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const ctx = { params: Promise.resolve({ id: unionId }) };

describe("PATCH /api/unions/[id]/bargaining/batch", () => {
  it("applies accept to every selected campaign and skips duplicates", async () => {
    const response = await PATCH(
      request({ campaignIds: [campaignA, campaignA, campaignB], action: "accept" }),
      ctx
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ completed: 2 });
    expect(actOnBargainingCampaignAsUnion).toHaveBeenCalledTimes(2);
    expect(actOnBargainingCampaignAsUnion).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      character,
      unionId,
      campaignA,
      "accept",
      80,
      undefined
    );
  });

  it("passes shared counter terms to each campaign", async () => {
    const terms = {
      wageLevel: 1.15,
      agreementDurationTurns: 48,
      noStrikeTurns: 24,
      pensionContributionRate: 0.05,
    };
    const response = await PATCH(
      request({ campaignIds: [campaignA, campaignB], action: "counter", terms }),
      ctx
    );
    expect(response.status).toBe(200);
    expect(actOnBargainingCampaignAsUnion).toHaveBeenCalledTimes(2);
    expect(vi.mocked(actOnBargainingCampaignAsUnion).mock.calls[0][6]).toEqual(terms);
  });

  it("rejects a counter without terms", async () => {
    const response = await PATCH(request({ campaignIds: [campaignA], action: "counter" }), ctx);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(actOnBargainingCampaignAsUnion).not.toHaveBeenCalled();
  });

  it("reports partial results and keeps the campaigns that landed", async () => {
    vi.mocked(actOnBargainingCampaignAsUnion)
      .mockResolvedValueOnce({ ok: false, status: 403, error: "You do not lead this union." })
      .mockResolvedValueOnce({ ok: true, status: 200 });
    const response = await PATCH(
      request({ campaignIds: [campaignA, campaignB], action: "escalate" }),
      ctx
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.completed).toBe(1);
    expect(body.results[0]).toMatchObject({ campaignId: campaignA, ok: false, status: 403 });
    expect(body.results[1]).toMatchObject({ campaignId: campaignB, ok: true });
  });
});
