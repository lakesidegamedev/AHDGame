import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { loadCollectiveAgreementEffects } from "./collectiveAgreementEffects";
import { evaluateBargainingPackage } from "./rules/bargainingPackage";

describe("loadCollectiveAgreementEffects", () => {
  it("uses the highest wage floor and applies no-strike protection only inside its term", async () => {
    const shared = new ObjectId();
    const peaceEnded = new ObjectId();
    const toArray = vi.fn().mockResolvedValue([
      { sectorIds: [shared, peaceEnded], wageLevel: 1.1, noStrikeUntilTurn: 90 },
      { sectorIds: [shared], wageLevel: 1.2, noStrikeUntilTurn: 110 },
    ]);
    const find = vi.fn().mockReturnValue({ toArray });
    const db = { collection: () => ({ find }) } as unknown as Db;

    const effects = await loadCollectiveAgreementEffects(db, 100);

    expect(effects.wageFloorBySectorId.get(shared.toString())).toBe(1.2);
    expect(effects.noStrikeProtectedSectorIds.has(shared.toString())).toBe(true);
    expect(effects.noStrikeProtectedSectorIds.has(peaceEnded.toString())).toBe(false);
    expect(find).toHaveBeenCalledWith(
      {
        status: "active",
        startsAtTurn: { $lte: 100 },
        expiresAtTurn: { $gt: 100 },
      },
      expect.anything()
    );
  });

  it("preserves negative moraleDelta and sub-1.0 productivityMultiplier from a single covering agreement", async () => {
    const sectorId = new ObjectId();
    const agreement = {
      sectorIds: [sectorId],
      wageLevel: 1,
      pensionContributionRate: 0,
      benefitsTier: "basic" as const,
      workweekHours: 48,
      severanceWeeks: 0,
      noStrikeUntilTurn: 105,
    };
    const expectedPkg = evaluateBargainingPackage({
      wageLevel: agreement.wageLevel,
      pensionContributionRate: agreement.pensionContributionRate,
      benefitsTier: agreement.benefitsTier,
      workweekHours: agreement.workweekHours,
      severanceWeeks: agreement.severanceWeeks,
    });
    expect(expectedPkg.moraleDelta).toBeLessThan(0);
    expect(expectedPkg.productivityMultiplier).toBeLessThan(1);

    const toArray = vi.fn().mockResolvedValue([agreement]);
    const find = vi.fn().mockReturnValue({ toArray });
    const db = { collection: () => ({ find }) } as unknown as Db;

    const effects = await loadCollectiveAgreementEffects(db, 100);
    const key = sectorId.toString();

    expect(effects.packageMoraleDeltaBySectorId.get(key)).toBe(expectedPkg.moraleDelta);
    expect(effects.packageProductivityMultiplierBySectorId.get(key)).toBe(
      expectedPkg.productivityMultiplier
    );
    expect(effects.packageLaborCostMultiplierBySectorId.get(key)).toBe(
      expectedPkg.laborCostMultiplier
    );
  });
});
