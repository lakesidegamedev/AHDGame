import { beforeEach, describe, it, expect, vi } from "vitest";

const ctx = vi.hoisted(() => ({
  guard: vi.fn(),
  open: vi.fn(),
  insert: vi.fn(),
  collection: vi.fn(),
  state: vi.fn(),
  budget: vi.fn(),
  enabled: vi.fn(),
}));

vi.mock(
  "@/lib/api/commands/country/[code]/executive/cabinet/[positionId]/defence-contracts/handlers",
  () => ({ requireDefenceHolder: ctx.guard })
);
vi.mock("@/lib/gameState", () => ({
  getGameState: ctx.state,
  getGameStateCore: ctx.state,
}));
vi.mock("@/lib/turn/ensureFederalBudget", () => ({ ensureFederalBudget: ctx.budget }));
vi.mock("@/lib/turn/defenseEnvelope", () => ({ resolveDefenseLineFrom: () => 5_000_000_000 }));
vi.mock("@/lib/turn/defenceBoardTurn", () => ({
  defenceBoardEnabled: ctx.enabled,
  boardPricePerLot: () => 1_000,
}));
vi.mock("@/lib/admin/seed/seedMilitaryUnits", () => ({ maxTechTierForPreset: () => 1 }));
vi.mock("@/lib/military/procurementBoard/liquidity", () => ({
  loadBoardLiquidity: async () => new Map(),
}));
vi.mock("@/lib/db/collections/defenceBoardOffers", () => ({
  listOpenBoardOffers: ctx.open,
  defenceBoardOffersCollection: ctx.collection,
}));

import {
  BOARD_MAX_LOTS_PER_OFFER,
  BOARD_MAX_OPEN_PER_COUNTRY,
} from "@/lib/military/procurementBoard/rules";
import { POST } from "./route";

const params = { params: Promise.resolve({ code: "us", positionId: "secretary_of_defense" }) };
const post = (body: unknown) =>
  POST(
    new Request(
      "http://localhost/api/country/us/executive/cabinet/secretary_of_defense/defence-board",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
    params
  );

describe("POST defence-board", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ctx.guard.mockResolvedValue({
      db: {},
      countryId: "US",
      user: { userId: "a".repeat(24) },
      member: {},
    });
    ctx.open.mockResolvedValue([]);
    ctx.insert.mockResolvedValue({ acknowledged: true });
    ctx.collection.mockReturnValue({ insertOne: ctx.insert });
    ctx.state.mockResolvedValue({ currentTurn: 10, currentYear: 1965 });
    ctx.budget.mockResolvedValue({ gdp: 1e12 });
    ctx.enabled.mockResolvedValue(true);
  });

  // The board writes the shortfall itself; this is the minister adding to it, so the
  // posting has to be written with the same lifetime and status an automatic one gets.
  it("writes a manual posting with the board's own lifetime and clock", async () => {
    const res = await post({ component: "ground", lots: 3 });
    expect(res.status).toBe(200);
    expect(ctx.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        countryId: "US",
        component: "ground",
        lots: 3,
        basis: "manual",
        status: "open",
        postedTurn: 10,
        expiresTurn: 22,
      })
    );
    expect(await res.json()).toMatchObject({ success: true, lots: 3 });
  });

  it("rejects an arm or a size the board does not take", async () => {
    expect((await post({ component: "laser", lots: 3 })).status).toBe(400);
    expect((await post({ component: "ground", lots: 0 })).status).toBe(400);
    expect((await post({ component: "ground", lots: BOARD_MAX_LOTS_PER_OFFER + 1 })).status).toBe(
      400
    );
    expect(ctx.insert).not.toHaveBeenCalled();
  });

  it("refuses when the board is already full", async () => {
    ctx.open.mockResolvedValue(
      Array.from({ length: BOARD_MAX_OPEN_PER_COUNTRY }, () => ({ lots: 1 })) as never
    );
    const res = await post({ component: "ground", lots: 2 });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(
      new RegExp(`already holding ${BOARD_MAX_OPEN_PER_COUNTRY} postings`)
    );
    expect(ctx.insert).not.toHaveBeenCalled();
  });

  // A world with the board switched off has no sweep to expire the posting, so a manual
  // one would sit on the side forever.
  it("refuses while the board is disabled", async () => {
    ctx.enabled.mockResolvedValue(false);
    expect((await post({ component: "ground", lots: 2 })).status).toBe(409);
    expect(ctx.insert).not.toHaveBeenCalled();
  });
});
