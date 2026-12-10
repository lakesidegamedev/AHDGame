import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  getDebtThreshold,
  calculateCreditRating,
  defaultScarTurnsRemaining,
  isDefaultScarActive,
  calculateInterestRate,
  processAnnualDebt,
  triggerDebtCeilingCrisis,
  resolveDebtCeilingCrisis,
  checkDebtCeilingCrisis,
  incrementCrisisTurns,
} from "./debt";
import { explainSovereignRate } from "./rules/sovereignRate";

describe("debt module", () => {
  describe("getDebtThreshold", () => {
    it("returns AAA for debt-to-GDP ratio below 0.6", () => {
      expect(getDebtThreshold(0.3)).toEqual({
        maxRatio: 0.6,
        rating: "AAA",
        interestRate: 0.02,
        gdpPenalty: 0,
        trustPenalty: 0,
      });
    });

    it("returns AAA for debt-to-GDP ratio exactly at 0.6", () => {
      expect(getDebtThreshold(0.6)).toEqual({
        maxRatio: 0.6,
        rating: "AAA",
        interestRate: 0.02,
        gdpPenalty: 0,
        trustPenalty: 0,
      });
    });

    it("returns AA for debt-to-GDP ratio between 0.6 and 0.8", () => {
      expect(getDebtThreshold(0.7)).toEqual({
        maxRatio: 0.8,
        rating: "AA",
        interestRate: 0.025,
        gdpPenalty: 0,
        trustPenalty: 0,
      });
    });

    it("returns A for debt-to-GDP ratio between 0.8 and 1.0", () => {
      expect(getDebtThreshold(0.9)).toEqual({
        maxRatio: 1.0,
        rating: "A",
        interestRate: 0.035,
        gdpPenalty: 0.1,
        trustPenalty: 0,
      });
    });

    it("returns BBB for debt-to-GDP ratio between 1.0 and 1.2", () => {
      expect(getDebtThreshold(1.1)).toEqual({
        maxRatio: 1.2,
        rating: "BBB",
        interestRate: 0.05,
        gdpPenalty: 0.2,
        trustPenalty: 0,
      });
    });

    it("returns BB for debt-to-GDP ratio between 1.2 and 1.5", () => {
      expect(getDebtThreshold(1.3)).toEqual({
        maxRatio: 1.5,
        rating: "BB",
        interestRate: 0.07,
        gdpPenalty: 0.3,
        trustPenalty: 5,
      });
    });

    it("returns B for debt-to-GDP ratio between 1.5 and 2.5", () => {
      expect(getDebtThreshold(2.0)).toEqual({
        maxRatio: 2.5,
        rating: "B",
        interestRate: 0.1,
        gdpPenalty: 0.5,
        trustPenalty: 10,
      });
    });

    it("returns B at exactly the extreme-distress boundary (2.5)", () => {
      expect(getDebtThreshold(2.5).rating).toBe("B");
    });

    it("returns CCC above the extreme-distress boundary (refs #3236)", () => {
      expect(getDebtThreshold(2.51)).toEqual({
        maxRatio: Infinity,
        rating: "CCC",
        interestRate: 0.14,
        gdpPenalty: 0.7,
        trustPenalty: 15,
      });
    });

    it("returns last threshold (CCC) for extremely high ratios", () => {
      expect(getDebtThreshold(100)).toEqual({
        maxRatio: Infinity,
        rating: "CCC",
        interestRate: 0.14,
        gdpPenalty: 0.7,
        trustPenalty: 15,
      });
    });
  });

  describe("calculateCreditRating", () => {
    it("returns AAA for low debt ratios", () => {
      expect(calculateCreditRating(0.5)).toBe("AAA");
    });

    it("returns AA for moderate debt ratios", () => {
      expect(calculateCreditRating(0.75)).toBe("AA");
    });

    it("returns A for elevated debt ratios", () => {
      expect(calculateCreditRating(0.95)).toBe("A");
    });

    it("returns BBB for high debt ratios", () => {
      expect(calculateCreditRating(1.15)).toBe("BBB");
    });

    it("returns BB for very high debt ratios", () => {
      expect(calculateCreditRating(1.4)).toBe("BB");
    });

    it("returns B for crisis-level debt ratios", () => {
      expect(calculateCreditRating(1.6)).toBe("B");
    });

    it("returns CCC for extreme-distress debt ratios (refs #3236)", () => {
      expect(calculateCreditRating(3.0)).toBe("CCC");
      expect(calculateCreditRating(5.0)).toBe("CCC");
    });

    it("healthy and merely-high ratios are unchanged by the CCC extension", () => {
      // Guard: the new band must not shift any rating below 250% debt/GDP.
      expect(calculateCreditRating(0.5)).toBe("AAA");
      expect(calculateCreditRating(1.4)).toBe("BB");
      expect(calculateCreditRating(2.4)).toBe("B");
    });
  });

  describe("calculateInterestRate", () => {
    it("returns 2% for AAA rating", () => {
      expect(calculateInterestRate(0.5)).toBe(0.02);
    });

    it("returns 2.5% for AA rating", () => {
      expect(calculateInterestRate(0.75)).toBe(0.025);
    });

    it("returns 3.5% for A rating", () => {
      expect(calculateInterestRate(0.95)).toBe(0.035);
    });

    it("returns 5% for BBB rating", () => {
      expect(calculateInterestRate(1.15)).toBe(0.05);
    });

    it("returns 7% for BB rating", () => {
      expect(calculateInterestRate(1.4)).toBe(0.07);
    });

    it("returns 10% for B rating", () => {
      expect(calculateInterestRate(1.6)).toBe(0.1);
    });

    it("returns 14% for CCC rating (refs #3236)", () => {
      expect(calculateInterestRate(3.0)).toBe(0.14);
    });

    it("uses current debt-to-GDP instead of a historical anchor", () => {
      const inheritedAnchor = {
        debtToGdpRatio: 0.07246376811594203,
        creditRating: "AA" as const,
        interestRate: 0.035,
      };
      const currentRatio = 0.35698525856922997;

      expect(calculateCreditRating(currentRatio, inheritedAnchor)).toBe("AAA");
      expect(calculateInterestRate(currentRatio, false, inheritedAnchor)).toBe(0.02);
    });
  });

  describe("processAnnualDebt", () => {
    const mockDb = {} as any;

    it("calculates interest payment correctly", async () => {
      const federalBudget = {
        debt: {
          principal: 1000000,
          interestRate: 0.03,
          ceiling: 2000000,
        },
        spending: {
          total: 500000,
        },
        revenue: {
          total: 450000,
        },
      } as any;

      const result = await processAnnualDebt(mockDb, federalBudget, 5000000);

      expect(result.interestPayment).toBe(30000); // 1000000 * 0.03
    });

    it("does not add the annual deficit to principal (per-turn engine owns it)", async () => {
      const federalBudget = {
        debt: { principal: 1000000, interestRate: 0.03, ceiling: 2000000 },
        spending: { total: 500000 },
        revenue: { total: 400000 }, // deficit 100000 — must NOT be added here anymore
        treasuryBalance: -1000000,
      } as any;

      const result = await processAnnualDebt(mockDb, federalBudget, 5000000);

      expect(result.newPrincipal).toBe(1000000); // bond-owned stock, unchanged by the deficit
    });

    it("passes the bond-owned stock through untouched by a negative treasury balance", async () => {
      const federalBudget = {
        debt: { principal: 400000, interestRate: 0.03, ceiling: 2000000 },
        spending: { total: 400000 },
        revenue: { total: 500000 },
        treasuryBalance: -250000,
      } as any;

      const result = await processAnnualDebt(mockDb, federalBudget, 5000000);

      // Cash and debt are separate positions (refs #1975): the balance never
      // re-derives the stock, so the stored bond-ledger value passes through.
      expect(result.newPrincipal).toBe(400000);
    });

    it("leaves a positive treasury balance and an empty bond stock exactly as read", async () => {
      const federalBudget = {
        debt: { principal: 0, interestRate: 0.03, ceiling: 200000 },
        spending: { total: 100000 },
        revenue: { total: 500000 },
        treasuryBalance: 750000,
      } as any;

      const result = await processAnnualDebt(mockDb, federalBudget, 5000000);

      expect(result.newPrincipal).toBe(0);
    });

    it("calculates debt-to-GDP ratio correctly", async () => {
      const federalBudget = {
        debt: {
          principal: 1000000,
          interestRate: 0.03,
          ceiling: 2000000,
        },
        spending: {
          total: 500000,
        },
        revenue: {
          total: 500000,
        },
      } as any;

      const result = await processAnnualDebt(mockDb, federalBudget, 5000000);

      expect(result.debtToGdpRatio).toBe(0.2); // 1000000 / 5000000
    });

    it("returns correct credit rating based on new debt-to-GDP ratio", async () => {
      const federalBudget = {
        debt: {
          principal: 900000,
          interestRate: 0.02,
          ceiling: 2000000,
        },
        spending: {
          total: 500000,
        },
        revenue: {
          total: 400000,
        },
        treasuryBalance: -900000,
      } as any;

      const result = await processAnnualDebt(mockDb, federalBudget, 5000000);

      // Bond-owned stock: 900000, ratio: 0.18 -> AAA
      expect(result.creditRating).toBe("AAA");
    });

    it("returns correct interest rate based on new debt-to-GDP ratio", async () => {
      const federalBudget = {
        debt: {
          principal: 4100000,
          interestRate: 0.03,
          ceiling: 6000000,
        },
        spending: {
          total: 500000,
        },
        revenue: {
          total: 400000,
        },
        treasuryBalance: -4100000,
      } as any;

      const result = await processAnnualDebt(mockDb, federalBudget, 5000000);

      // Ladder rate for A is 0.035. The stock rolls over at 3.5% with no
      // nominal growth and a primary balance of only +0.46% of GDP, so the
      // ratio climbs about 2.4 points a year and the trajectory premium adds
      // 0.24pp on top of the ladder.
      expect(result.interestRate).toBeCloseTo(0.03741, 5);
    });

    it("prices from nominal growth, so inflation is not charged as a rising ratio", async () => {
      const budgetWith = (inflationRate: number) =>
        ({
          debt: { principal: 4100000, interestRate: 0.03, ceiling: 6000000 },
          spending: { total: 500000 },
          revenue: { total: 400000 },
          treasuryBalance: -4100000,
          economicFactors: { gdpGrowth: 2, inflationRate },
        }) as any;

      const nominal = await processAnnualDebt(mockDb, budgetWith(3), 5000000);
      const realOnly = await processAnnualDebt(mockDb, budgetWith(0), 5000000);

      // 2% real plus 3% inflation beats the 3.5% ladder rate, so the ratio holds
      // or falls. Reading real growth alone made the same year look like a climb.
      expect(nominal.debtTrajectory).not.toBe("rising");
      expect(realOnly.debtTrajectory).toBe("rising");
      expect(nominal.interestRate).toBeLessThan(realOnly.interestRate);
    });

    it("raises the path for a deflating country instead of flooring inflation", async () => {
      const deflating = await processAnnualDebt(
        mockDb,
        {
          debt: { principal: 4100000, interestRate: 0.03, ceiling: 6000000 },
          spending: { total: 500000 },
          revenue: { total: 400000 },
          treasuryBalance: -4100000,
          economicFactors: { gdpGrowth: 1, inflationRate: -3 },
        } as any,
        5000000
      );

      // 1% real and 3% deflation is a shrinking nominal economy, so the same
      // primary balance now leaves the ratio climbing above its ladder rate.
      expect(deflating.debtTrajectory).toBe("rising");
      expect(deflating.interestRate).toBeGreaterThan(0.035);
    });

    it("detects when debt ceiling is exceeded", async () => {
      const federalBudget = {
        debt: {
          principal: 2100000,
          interestRate: 0.03,
          ceiling: 2000000,
        },
        spending: {
          total: 500000,
        },
        revenue: {
          total: 300000,
        },
        treasuryBalance: -2100000,
      } as any;

      const result = await processAnnualDebt(mockDb, federalBudget, 5000000);

      // Derived principal: 2100000 > ceiling 2000000
      expect(result.ceilingExceeded).toBe(true);
    });

    it("returns false when debt ceiling is not exceeded", async () => {
      const federalBudget = {
        debt: {
          principal: 1000000,
          interestRate: 0.03,
          ceiling: 2000000,
        },
        spending: {
          total: 500000,
        },
        revenue: {
          total: 450000,
        },
      } as any;

      const result = await processAnnualDebt(mockDb, federalBudget, 5000000);

      // New principal: 1050000 < ceiling 2000000
      expect(result.ceilingExceeded).toBe(false);
    });
  });

  describe("debt ceiling crisis functions", () => {
    const mockDb = {
      collection: vi.fn().mockReturnThis(),
      updateOne: vi.fn(),
      findOne: vi.fn(),
      findOneAndUpdate: vi.fn(),
    };

    beforeEach(() => {
      vi.clearAllMocks();
    });

    describe("triggerDebtCeilingCrisis", () => {
      it("creates debt ceiling crisis document", async () => {
        mockDb.updateOne.mockResolvedValue({ modifiedCount: 1 });

        await triggerDebtCeilingCrisis(mockDb as any, 2026);

        expect(mockDb.collection).toHaveBeenCalledWith("gameState");
        expect(mockDb.updateOne).toHaveBeenCalledWith(
          { _id: "debt_ceiling_crisis" },
          {
            $set: expect.objectContaining({
              active: true,
              triggeredYear: 2026,
              resolved: false,
            }),
          },
          { upsert: true }
        );
      });
    });

    describe("resolveDebtCeilingCrisis", () => {
      it("marks debt ceiling crisis as resolved", async () => {
        mockDb.updateOne.mockResolvedValue({ modifiedCount: 1 });

        await resolveDebtCeilingCrisis(mockDb as any);

        expect(mockDb.collection).toHaveBeenCalledWith("gameState");
        expect(mockDb.updateOne).toHaveBeenCalledWith(
          { _id: "debt_ceiling_crisis" },
          {
            $set: expect.objectContaining({
              active: false,
              resolved: true,
            }),
          }
        );
      });
    });

    describe("checkDebtCeilingCrisis", () => {
      it("returns active crisis when exists", async () => {
        const mockCrisis = {
          _id: "debt_ceiling_crisis",
          active: true,
          triggeredAt: new Date(),
          turnsElapsed: 5,
        };
        mockDb.findOne.mockResolvedValue(mockCrisis);

        const result = await checkDebtCeilingCrisis(mockDb as any);

        expect(result).toEqual(mockCrisis);
        expect(mockDb.findOne).toHaveBeenCalledWith({
          _id: "debt_ceiling_crisis",
          active: true,
        });
      });

      it("returns null when no active crisis", async () => {
        mockDb.findOne.mockResolvedValue(null);

        const result = await checkDebtCeilingCrisis(mockDb as any);

        expect(result).toBeNull();
      });
    });

    describe("incrementCrisisTurns", () => {
      it("increments turns elapsed and returns new value", async () => {
        mockDb.findOneAndUpdate.mockResolvedValue({
          turnsElapsed: 6,
        });

        const result = await incrementCrisisTurns(mockDb as any);

        expect(result).toBe(6);
        expect(mockDb.findOneAndUpdate).toHaveBeenCalledWith(
          { _id: "debt_ceiling_crisis", active: true },
          { $inc: { turnsElapsed: 1 } },
          { returnDocument: "after" }
        );
      });

      it("returns 0 when no active crisis", async () => {
        mockDb.findOneAndUpdate.mockResolvedValue(null);

        const result = await incrementCrisisTurns(mockDb as any);

        expect(result).toBe(0);
      });
    });
  });
});


describe("post-default scar", () => {
  const scar = (lastDefaultTurn: number | null, currentTurn: number) => ({
    lastDefaultTurn,
    currentTurn,
  });

  it("counts the scar window down from the default turn", () => {
    expect(defaultScarTurnsRemaining(scar(388, 388))).toBe(100);
    expect(defaultScarTurnsRemaining(scar(388, 438))).toBe(50);
    expect(defaultScarTurnsRemaining(scar(388, 488))).toBe(0);
    expect(defaultScarTurnsRemaining(scar(388, 553))).toBe(0);
  });

  it("does nothing without a recorded default", () => {
    expect(defaultScarTurnsRemaining(undefined)).toBe(0);
    expect(defaultScarTurnsRemaining(scar(null, 500))).toBe(0);
    expect(isDefaultScarActive(scar(null, 500))).toBe(false);
    expect(isDefaultScarActive(undefined)).toBe(false);
  });

  it("holds a debt-free sovereign at CCC instead of snapping back to AAA", () => {
    // The defect: repudiation zeroes the principal, so the ladder reads AAA.
    expect(getDebtThreshold(0).rating).toBe("AAA");
    expect(getDebtThreshold(0, undefined, scar(388, 400)).rating).toBe("CCC");
    expect(calculateCreditRating(0, undefined, scar(388, 400))).toBe("CCC");
  });

  it("prices the scar too, so the board and the rate agree", () => {
    expect(getDebtThreshold(0).interestRate).toBeCloseTo(0.02, 10);
    expect(getDebtThreshold(0, undefined, scar(388, 400)).interestRate).toBeCloseTo(0.14, 10);
  });

  it("releases the sovereign once the window closes", () => {
    expect(getDebtThreshold(0, undefined, scar(388, 488)).rating).toBe("AAA");
    expect(getDebtThreshold(0, undefined, scar(388, 488)).interestRate).toBeCloseTo(0.02, 10);
  });

  it("leaves the ladder alone for countries that never defaulted", () => {
    expect(getDebtThreshold(2.6, undefined, scar(null, 400)).rating).toBe("CCC");
    expect(getDebtThreshold(0.7, undefined, scar(null, 400)).rating).toBe("AA");
  });

  it("surfaces the scar in the rate explanation", () => {
    const base = {
      debtToGdpRatio: 0,
      primaryBalanceToGdp: 0.01,
      realGrowthPct: 2,
      inflationPct: 2,
      investorConfidence: 1,
      imfBailoutActive: false,
    };
    const scarred = explainSovereignRate({ ...base, lastDefaultTurn: 388, currentTurn: 400 });
    expect(scarred.defaultScarActive).toBe(true);
    expect(scarred.ladderRating).toBe("CCC");
    expect(scarred.effectiveRate).toBeGreaterThanOrEqual(0.14);

    const clean = explainSovereignRate({ ...base, lastDefaultTurn: null, currentTurn: 400 });
    expect(clean.defaultScarActive).toBe(false);
    expect(clean.ladderRating).toBe("AAA");
    expect(clean.effectiveRate).toBeLessThan(0.14);
  });
});
