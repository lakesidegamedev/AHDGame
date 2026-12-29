import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { TRADE_MINISTER_POSITION_BY_COUNTRY } from "@/lib/constants/internationalOrganizations";

const mocks = vi.hoisted(() => ({
  refund: vi.fn(),
  spend: vi.fn(),
  impose: vi.fn(),
  minister: vi.fn(),
  member: vi.fn(),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuthWithCharacter: async () => ({
    ok: true,
    user: { isAdmin: false, character: { _id: new ObjectId(), name: "Minister" } },
  }),
}));
vi.mock("@/lib/api/requireTradeMinister", () => ({ requireTradeMinister: mocks.minister }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/db/collections/cabinetMembers", () => ({
  getCabinetMembersCollection: () => ({ findOne: mocks.member }),
}));
vi.mock("@/lib/cabinet/ministerialActionPool", () => ({
  resolveMinisterialRemaining: async () => 1,
  spendMinisterialAction: mocks.spend,
  refundMinisterialAction: mocks.refund,
}));
vi.mock("@/lib/gameState", () => ({
  getGameState: async () => null,
  getGameStateCore: async () => null,
}));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: async () => 5 }));
vi.mock("@/lib/trade/commands/embargoCommands", () => ({
  imposeEmbargo: mocks.impose,
  liftEmbargo: vi.fn(),
}));
import { POST } from "./route";

describe("trade embargo action refund", () => {
  it("refunds the actual charged day when imposing the embargo fails", async () => {
    const member = { _id: new ObjectId() };
    mocks.member.mockResolvedValue(member);
    mocks.minister.mockResolvedValue({
      ok: true,
      auth: { positionId: TRADE_MINISTER_POSITION_BY_COUNTRY.US },
    });
    mocks.spend.mockResolvedValue({ ok: true, remaining: 0, spentDay: "2026-03-07" });
    mocks.impose.mockResolvedValue({ ok: false, error: "Cannot impose" });
    const response = await POST(
      new Request("http://localhost/api/world/trade/embargoes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sourceCountry: "US",
          targetCountry: "CA",
          commodity: "steel",
          direction: "both",
          mode: "block",
          durationTurns: 1,
        }),
      })
    );
    expect(response.status).toBe(400);
    expect(mocks.refund).toHaveBeenCalledWith(expect.anything(), "US", member, "2026-03-07");
  });
});
