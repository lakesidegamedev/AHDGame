import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import {
  RACE_RALLY_ACTION_COST,
  RACE_RALLY_FUNDS_COST,
  SUPPORT_RALLY_FULL_VALUE,
} from "@/lib/elections/engine/electionFormulaFactors";
import { buildRallyAccrualEntry } from "@/lib/elections/campaigns/supportAccrual";

const mocks = vi.hoisted(() => ({
  requireAuthWithCharacter: vi.fn(),
  checkRateLimit: vi.fn(() => ({ ok: true })),
  resolveElectionRouteParam: vi.fn(),
  getGameTime: vi.fn(),
  isForexEnabled: vi.fn(async () => false),
  loadCharacterFxRate: vi.fn(async () => ({ rate: 1 })),
  getDb: vi.fn(),
  candidateFindOne: vi.fn(),
  candidateFindOneAndUpdate: vi.fn(),
  candidateUpdateOne: vi.fn(),
  charFindOne: vi.fn(),
  charFindOneAndUpdate: vi.fn(),
}));

vi.mock("@/lib/api/requireAuth", () => ({
  requireAuthWithCharacter: mocks.requireAuthWithCharacter,
}));
vi.mock("@/lib/api/rateLimit", () => ({
  CAMPAIGN_ACTION_LIMITS: { maxRequests: 30, windowMs: 60_000 },
  checkRateLimit: mocks.checkRateLimit,
  rateLimitResponse: vi.fn(() => new Response("rate limited", { status: 429 })),
}));
vi.mock("@/lib/elections/electionParamResolution", () => ({
  resolveElectionRouteParam: mocks.resolveElectionRouteParam,
}));
vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: mocks.getGameTime,
}));
vi.mock("@/lib/currency/featureFlag", () => ({
  isForexEnabled: mocks.isForexEnabled,
}));
vi.mock("@/lib/currency/characterFunds", () => ({
  getHomeCurrency: vi.fn(() => "USD"),
  loadCharacterFxRate: mocks.loadCharacterFxRate,
}));
vi.mock("@/lib/mongodb", () => ({
  getDb: mocks.getDb,
}));
vi.mock("@/lib/db/repositories/electionCandidates", () => ({
  electionCandidatesCollection: () => ({
    findOne: mocks.candidateFindOne,
    findOneAndUpdate: mocks.candidateFindOneAndUpdate,
    updateOne: mocks.candidateUpdateOne,
  }),
}));
vi.mock("@/lib/db/repositories/characters", () => ({
  charactersCollection: () => ({
    findOne: mocks.charFindOne,
    findOneAndUpdate: mocks.charFindOneAndUpdate,
  }),
}));

import { POST } from "./route";

describe("POST /api/elections/[id]/rally", () => {
  const electionId = new ObjectId();
  const charId = new ObjectId();
  const candId = new ObjectId();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDb.mockResolvedValue({});
    mocks.requireAuthWithCharacter.mockResolvedValue({
      ok: true,
      user: { userId: "u1", character: { _id: charId, countryId: "US" } },
    });
    mocks.resolveElectionRouteParam.mockResolvedValue({
      ok: true,
      election: { _id: electionId, status: "active", electionType: "senate", countryId: "US" },
    });
    mocks.getGameTime.mockResolvedValue({ currentTurn: 120 });
    mocks.candidateFindOne.mockResolvedValue({
      _id: candId,
      electionId,
      characterId: charId,
      status: "active",
      support: 50,
    });
    mocks.charFindOne.mockResolvedValue({
      _id: charId,
      actions: 20,
      funds: 5000,
      favorability: 55,
      countryId: "US",
    });
  });

  it("holds a rally in a regular race, bumps Support + queues drip, and debits actions/funds", async () => {
    const { immediateBump } = buildRallyAccrualEntry(SUPPORT_RALLY_FULL_VALUE);
    mocks.candidateFindOneAndUpdate.mockResolvedValue({
      _id: candId,
      support: 50 + immediateBump,
      lastRallyTurn: 120,
    });
    mocks.charFindOneAndUpdate.mockResolvedValue({
      actions: 20 - RACE_RALLY_ACTION_COST,
      funds: 5000 - RACE_RALLY_FUNDS_COST,
      favorability: 56,
    });

    const res = await POST(
      new Request("http://localhost/api/elections/x/rally", { method: "POST" }),
      {
        params: Promise.resolve({ id: electionId.toHexString() }),
      }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.support).toBe(50 + immediateBump);
    expect(body.immediateBump).toBe(immediateBump);
    expect(body.remainingActions).toBe(20 - RACE_RALLY_ACTION_COST);
    expect(body.remainingFunds).toBe(5000 - RACE_RALLY_FUNDS_COST);
  });

  it("rejects a second rally on the same turn with 409", async () => {
    mocks.candidateFindOne.mockResolvedValue({
      _id: candId,
      electionId,
      characterId: charId,
      status: "active",
      support: 56,
      lastRallyTurn: 120,
    });

    const res = await POST(
      new Request("http://localhost/api/elections/x/rally", { method: "POST" }),
      {
        params: Promise.resolve({ id: electionId.toHexString() }),
      }
    );
    expect(res.status).toBe(409);
  });

  it("rejects non-candidates with 403", async () => {
    mocks.candidateFindOne.mockResolvedValue(null);
    const res = await POST(
      new Request("http://localhost/api/elections/x/rally", { method: "POST" }),
      {
        params: Promise.resolve({ id: electionId.toHexString() }),
      }
    );
    expect(res.status).toBe(403);
  });

  it("rejects when player lacks actions", async () => {
    mocks.charFindOne.mockResolvedValue({
      _id: charId,
      actions: 2,
      funds: 5000,
      favorability: 55,
      countryId: "US",
    });
    const res = await POST(
      new Request("http://localhost/api/elections/x/rally", { method: "POST" }),
      {
        params: Promise.resolve({ id: electionId.toHexString() }),
      }
    );
    expect(res.status).toBe(400);
  });
});
