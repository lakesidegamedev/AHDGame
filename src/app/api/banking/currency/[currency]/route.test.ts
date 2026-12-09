import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const state = vi.hoisted(() => ({
  corporations: [] as Array<Record<string, unknown>>,
  centralBank: { primeRate: 4.25 } as Record<string, unknown> | null,
  insuranceFund: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn().mockResolvedValue({
    collection: (name: string) => ({
      find: () => ({
        toArray: async () => (name === "corporations" ? state.corporations : []),
      }),
      findOne: async () => {
        if (name === "gameConfig") return { _id: "default", privateBankingEnabled: true };
        if (name === "centralBanks") return state.centralBank;
        if (name === "depositInsuranceFunds") return state.insuranceFund;
        return null;
      },
    }),
  }),
}));

vi.mock("@/lib/api/requireAuth", () => ({
  requireAuth: vi.fn().mockResolvedValue({ ok: true, user: { isAdmin: true, character: null } }),
}));
vi.mock("@/lib/banking/featureFlag", () => ({
  isPrivateBankingEnabled: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/banking/charter", () => ({
  isChairOfCurrencyBank: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/banking/reserves", () => ({
  getReserveRequirement: vi.fn().mockResolvedValue(0.1),
  RESERVE_REQUIREMENT_MIN: 0.05,
  RESERVE_REQUIREMENT_MAX: 0.3,
}));
vi.mock("@/lib/banking/insurance", () => ({
  getInsuredCap: vi.fn().mockResolvedValue(250_000),
}));
vi.mock("@/lib/banking/regulationQ", () => ({
  getRateCorridors: vi.fn().mockResolvedValue({
    deposit: { minOffset: -4, maxOffset: 0 },
    lending: { minOffset: 0.25, maxOffset: 6 },
  }),
}));

import { GET } from "./route";

describe("GET /api/banking/currency/[currency]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.centralBank = { primeRate: 4.25 };
    state.insuranceFund = {
      _id: "USD",
      balance: 2_000_000,
      insuredCap: 250_000,
      premiumsCollectedLifetime: 2_500_000,
      payoutsLifetime: 500_000,
      treasuryBackstopLifetime: 0,
    };
    state.corporations = [
      {
        _id: new ObjectId(),
        sequentialId: 10,
        name: "Healthy National Bank",
        bankCharter: {
          status: "active",
          type: "universal",
          currency: "USD",
          npcDeposits: 10_000_000,
          playerDeposits: 0,
          totalDeposits: 10_000_000,
          totalLoans: 7_000_000,
          cashReserves: 1_500_000,
          sovereignTreasuryMarkValue: 500_000,
          postedCapital: 1_200_000,
          capitalStanding: "adequate",
          capitalRatio: 0.14,
          stressedCapitalRatio: 0.11,
          confidence: 0.92,
          warningBand: "green",
          panicTurns: 0,
          discountWindowDebt: 0,
          depositOffset: -1,
          lendingOffset: 2,
        },
      },
      {
        _id: new ObjectId(),
        sequentialId: 11,
        name: "Troubled Regional Bank",
        bankCharter: {
          status: "active",
          type: "retail",
          currency: "USD",
          npcDeposits: 5_000_000,
          playerDeposits: 0,
          totalDeposits: 5_000_000,
          totalLoans: 4_500_000,
          cashReserves: 350_000,
          sovereignTreasuryMarkValue: 0,
          postedCapital: 250_000,
          capitalStanding: "undercapitalized",
          capitalRatio: 0.05,
          stressedCapitalRatio: 0.03,
          confidence: 0.41,
          warningBand: "red",
          panicTurns: 1,
          discountWindowDebt: 400_000,
          depositOffset: -0.5,
          lendingOffset: 3,
        },
      },
    ];
  });

  it("returns chartered banks sorted by risk with reconciled system totals and policy corridors", async () => {
    const res = await GET(new Request("http://localhost/api/banking/currency/usd"), {
      params: Promise.resolve({ currency: "usd" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.banks).toHaveLength(2);
    expect(body.banks[0].name).toBe("Troubled Regional Bank");
    expect(body.banks[1].name).toBe("Healthy National Bank");

    expect(body.systemSummary.activeBanks).toBe(2);
    expect(body.systemSummary.totalDeposits).toBe(15_000_000);
    expect(body.systemSummary.totalLoans).toBe(11_500_000);
    expect(body.systemSummary.totalCashReserves).toBe(2_350_000);
    expect(body.systemSummary.totalDiscountWindowDebt).toBe(400_000);
    expect(body.systemSummary.atRiskBanks).toBe(1);
    expect(body.systemSummary.undercapitalizedBanks).toBe(1);
    expect(body.policyCorridors.primeRate).toBe(4.25);
    expect(body.policyCorridors.discountWindowSpreadPp).toBe(3);
    expect(body.policyCorridors.discountWindowRate).toBe(7.25);
  });
});
