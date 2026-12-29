import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { planEuroSettlement } from "@/lib/currency/euro/rules";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getDb: vi.fn(),
  getGameState: vi.fn(),
  executeMonetaryOperation: vi.fn(),
  existingLiquidityAdvance: vi.fn(),
  existingMonetaryOperation: vi.fn(),
  snapshotMoneySupply: vi.fn(),
}));

vi.mock("@/lib/api/requireAuth", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/gameState", () => ({
  getGameState: mocks.getGameState,
  getGameStateCore: mocks.getGameState,
}));
vi.mock("@/lib/moneySupply/operations", () => ({
  DIRECT_ADVANCE_GDP_CAP: 0.005,
  LIQUIDITY_INJECTION_GDP_CAP: 0.01,
  MONETARY_OPERATION_COOLDOWN_TURNS: 4,
  executeMonetaryOperation: mocks.executeMonetaryOperation,
}));
vi.mock("@/lib/moneySupply/liquidityAdvance", () => ({
  existingLiquidityAdvance: mocks.existingLiquidityAdvance,
  LiquidityAdvanceRejected: class extends Error {},
}));
vi.mock("@/lib/moneySupply/monetaryOperationJournal", () => ({
  existingMonetaryOperation: mocks.existingMonetaryOperation,
  MonetaryOperationRejected: class extends Error {},
}));
vi.mock("@/lib/moneySupply/snapshot", () => ({
  snapshotMoneySupply: mocks.snapshotMoneySupply,
}));

import { POST } from "./route";

const CHAIR_ID = "chair-1";

function request(body: unknown) {
  return new Request("http://localhost/api/country/US/central-bank/monetary-operation", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function context(code = "US") {
  return { params: Promise.resolve({ code }) };
}

function authenticatedUser(overrides: Record<string, unknown> = {}) {
  return {
    ok: true as const,
    user: {
      userId: "user-1",
      username: "chair-user",
      isAdmin: false,
      character: { _id: CHAIR_ID, name: "Chair One" },
      ...overrides,
    },
  };
}

function configureDb({
  enabled = true,
  chairCharacterId = CHAIR_ID,
  chairControlsLocked = false,
  lastMonetaryOperationTurn,
}: {
  enabled?: boolean;
  chairCharacterId?: string;
  chairControlsLocked?: boolean;
  lastMonetaryOperationTurn?: number;
} = {}) {
  const documents: Record<string, unknown> = {
    centralBanks: {
      _id: "central_bank_US",
      countryId: "US",
      chairCharacterId,
      chairControlsLocked,
      lastMonetaryOperationTurn,
    },
    federalBudget: { _id: "federal", countryId: "US", gdp: 1_000_000 },
    gameConfig: { _id: "default", moneySupplyEnabled: enabled },
  };
  const db = {
    collection: vi.fn((name: string) => ({
      findOne: vi.fn().mockResolvedValue(documents[name] ?? null),
    })),
  };
  mocks.getDb.mockResolvedValue(db);
  mocks.getGameState.mockResolvedValue({ currentTurn: 20 });
  return db;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAuth.mockResolvedValue(authenticatedUser());
  mocks.executeMonetaryOperation.mockResolvedValue({
    type: "qe",
    amount: 1_000,
    turn: 20,
    actorName: "Chair One",
  });
  mocks.snapshotMoneySupply.mockResolvedValue({});
  mocks.existingLiquidityAdvance.mockResolvedValue(false);
  mocks.existingMonetaryOperation.mockResolvedValue(false);
});

describe("POST /api/country/[code]/central-bank/monetary-operation", () => {
  it("stops unauthenticated requests before reading game state", async () => {
    mocks.requireAuth.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const response = await POST(request({ type: "qe", bondId: "bond-1", units: 10 }), context());

    expect(response.status).toBe(401);
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("returns 409 when money supply is not explicitly enabled", async () => {
    configureDb({ enabled: false });

    const response = await POST(request({ type: "qe", bondId: "bond-1", units: 10 }), context());

    expect(response.status).toBe(409);
    expect(mocks.executeMonetaryOperation).not.toHaveBeenCalled();
  });

  it("rejects a non-chair", async () => {
    configureDb({ chairCharacterId: "someone-else" });

    const response = await POST(request({ type: "qe", bondId: "bond-1", units: 10 }), context());

    expect(response.status).toBe(403);
    expect(mocks.executeMonetaryOperation).not.toHaveBeenCalled();
  });

  it("enforces the chair cooldown", async () => {
    configureDb({ lastMonetaryOperationTurn: 18 });

    const response = await POST(request({ type: "qe", bondId: "bond-1", units: 10 }), context());

    expect(response.status).toBe(409);
    expect(mocks.executeMonetaryOperation).not.toHaveBeenCalled();
  });

  it("executes a valid chair operation and refreshes the snapshot", async () => {
    const db = configureDb();

    const response = await POST(
      request({ type: "qe", bondId: "bond-1", units: 10, reason: "Support demand" }),
      context("us")
    );

    expect(response.status).toBe(200);
    expect(mocks.executeMonetaryOperation).toHaveBeenCalledWith(db, {
      countryId: "US",
      type: "qe",
      turn: 20,
      actorName: "Chair One",
      actorClass: "player",
      reason: "Support demand",
      amount: 0,
      bondId: "bond-1",
      units: 10,
      operationId: undefined,
      bypassCooldown: false,
    });
    expect(mocks.snapshotMoneySupply).toHaveBeenCalledWith(db, 20);
  });
});

it("allows an authorized exact command replay after its cooldown stamp", async () => {
  const db = configureDb({ lastMonetaryOperationTurn: 20 });
  mocks.existingLiquidityAdvance.mockResolvedValue(true);
  const response = await POST(
    request({ type: "liquidity_injection", amount: 500, operationId: "original-operation" }),
    context()
  );
  expect(response.status).toBe(200);
  expect(mocks.executeMonetaryOperation).toHaveBeenCalledWith(
    db,
    expect.objectContaining({ operationId: "original-operation", bypassCooldown: false })
  );
});
it("keeps a fresh command subject to the existing cooldown", async () => {
  configureDb({ lastMonetaryOperationTurn: 20 });
  const response = await POST(
    request({ type: "liquidity_injection", amount: 500, operationId: "fresh-operation" }),
    context()
  );
  expect(response.status).toBe(409);
  expect(mocks.executeMonetaryOperation).not.toHaveBeenCalled();
});
describe("euro monetary-operation authority", () => {
  it.each([false, true])(
    "requires the common chair while retaining UK accounting (common chair: %s)",
    async (commonChair) => {
      const db = createMockDb();
      mocks.getDb.mockResolvedValue(db);
      mocks.getGameState.mockResolvedValue({ currentTurn: 400 });
      const union = planEuroSettlement({
        year: 1999,
        turn: 385,
        preset: "1991-default",
        europeanMembers: ["DE", "IE", "UK"],
        consentedCountries: ["DE", "IE", "UK"],
        rates: { EUR: 0.85, IEP: 0.7, GBP: 0.6 },
      }).union;
      db.collection("gameState").findOne.mockResolvedValue({ euroMonetaryUnion: union });
      db.collection("gameConfig").findOne.mockResolvedValue({ moneySupplyEnabled: true });
      db.collection("federalBudget").findOne.mockResolvedValue({ gdp: 1000000 });
      db.collection("centralBanks").findOne.mockImplementation(
        async ({ _id }: { _id: string }) => ({
          _id,
          countryId: _id === "ECB" ? "DE" : "UK",
          chairCharacterId: _id === "ECB" ? (commonChair ? CHAIR_ID : "common-chair") : CHAIR_ID,
        })
      );
      const response = await POST(
        request({ type: "liquidity_injection", amount: 1000 }),
        context("UK")
      );
      expect(response.status).toBe(commonChair ? 200 : 403);
      if (commonChair)
        expect(mocks.executeMonetaryOperation).toHaveBeenCalledWith(
          db,
          expect.objectContaining({ countryId: "UK", amount: 1000 })
        );
      else expect(mocks.executeMonetaryOperation).not.toHaveBeenCalled();
    }
  );
});

it.each(["qe", "qt", "treasury_advance"])(
  "allows an authorized exact %s retry after cooldown",
  async (type) => {
    const db = configureDb({ lastMonetaryOperationTurn: 20 });
    mocks.existingMonetaryOperation.mockResolvedValue(true);
    const response = await POST(
      request({
        type,
        amount: 500,
        bondId: "bond-1",
        units: 10,
        operationId: "original-operation",
      }),
      context()
    );
    expect(response.status).toBe(200);
    expect(mocks.existingMonetaryOperation).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ type, operationId: "original-operation" })
    );
    expect(mocks.executeMonetaryOperation).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ type, operationId: "original-operation", bypassCooldown: false })
    );
  }
);
