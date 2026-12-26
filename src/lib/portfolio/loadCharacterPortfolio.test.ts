import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";

vi.mock("@/lib/gameState", () => ({
  getGameState: vi.fn().mockResolvedValue({ currentTurn: 20 }),
}));
vi.mock("@/lib/currency/corporationCapital", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/currency/corporationCapital")>()),
  loadFxRatesByCurrency: vi.fn().mockResolvedValue(new Map([["USD", 1]])),
  fillAuthoredEraRates: vi.fn(async (_db: unknown, rates: Map<string, number>) => rates),
}));
vi.mock("@/lib/budget/playerIncomeTaxSummary", () => ({
  loadPlayerIncomeTaxSummary: vi.fn().mockResolvedValue({
    unpaidTaxAnchor: 0,
    estimatedTaxAnchor: 0,
    filingDueTurn: null,
  }),
}));
vi.mock("@/lib/indexFunds/corporationPortfolio", () => ({
  loadCharacterFundPortfolio: vi.fn().mockResolvedValue({ valueAnchor: 0, holdings: [] }),
}));
vi.mock("@/lib/api/savings/savingsApy", () => ({
  loadSavingsApyForCharacter: vi.fn().mockResolvedValue({}),
}));

import { loadPortfolioForCharacter } from "./loadCharacterPortfolio";

describe("loadPortfolioForCharacter query projections and FX reuse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses $elemMatch projections, minimal earliestSnapshot projection, and reuses liveRates", async () => {
    const db = createMockDb();
    const charId = new ObjectId();
    const corpId = new ObjectId();
    const bondId = new ObjectId();

    const corpProject = vi.fn().mockReturnValue({
      toArray: async () => [
        {
          _id: corpId,
          name: "Acme",
          sharePrice: 50,
          liquidCurrencyCode: "USD",
          countryId: COUNTRY_CONFIGS.US.id,
          shareholders: [{ characterId: charId, shares: 10 }],
        },
      ],
    });
    const bondProject = vi.fn().mockReturnValue({
      toArray: async () => [
        {
          _id: bondId,
          corporationId: corpId,
          issuerType: "corporation",
          countryId: COUNTRY_CONFIGS.US.id,
          currencyCode: "USD",
          couponRate: 5,
          maturityTurns: 48,
          maturityTurn: 60,
          marketPrice: 1,
          defaulted: false,
          holders: [{ characterId: charId, units: 2 }],
        },
      ],
    });
    const historyProject = vi.fn().mockReturnValue({
      toArray: async () => [{ turn: 20, totalValue: 1000, netValue: 1000 }],
    });
    const earliestProject = vi.fn().mockReturnValue({
      next: async () => ({ turn: 1, totalValue: 800 }),
    });

    db.collection("corporations").find.mockImplementation((query: Record<string, unknown>) => {
      if ("shareholders.characterId" in query) return { project: corpProject };
      return {
        project: vi.fn().mockReturnValue({
          toArray: async () => [{ _id: corpId, name: "Acme", sequentialId: 1 }],
        }),
      };
    });
    db.collection("bonds").find.mockReturnValue({ project: bondProject });
    db.collection("portfolioHistory").find.mockReturnValue({
      sort: vi.fn((order: { turn: number }) => ({
        limit: vi.fn(() => ({
          project: order.turn === -1 ? historyProject : earliestProject,
        })),
      })),
    });

    const result = await loadPortfolioForCharacter(
      db as never,
      {
        _id: charId,
        userId: new ObjectId(),
        name: "Tester",
        countryId: COUNTRY_CONFIGS.US.id,
        funds: 100,
      } as never,
      false
    );

    expect(corpProject).toHaveBeenCalledWith(
      expect.objectContaining({
        shareholders: { $elemMatch: { characterId: charId } },
      })
    );
    expect(bondProject).toHaveBeenCalledWith(
      expect.objectContaining({
        holders: { $elemMatch: { characterId: charId } },
      })
    );
    expect(earliestProject).toHaveBeenCalledWith({
      _id: 0,
      turn: 1,
      totalValue: 1,
    });
    // forexEnabled=false omits exchangeRatesSnapshot from history projection.
    const passedHistoryProj = historyProject.mock.calls[0]?.[0] as Record<string, unknown>;
    expect("exchangeRatesSnapshot" in passedHistoryProj).toBe(false);
    // Redundant exchangeRates collection read is never executed.
    expect(db.collectionMocks.exchangeRates?.find).toBeUndefined();
    expect(result.totalValue).toBe(500);
    expect(result.totalBondValue).toBe(2000);
    expect(result.capitalGainsBaselineTurn).toBe(1);
    expect(result.totalCapitalGains).toBe(1700);
  });
});
