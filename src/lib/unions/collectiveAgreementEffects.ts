import type { Db } from "mongodb";
import { clampWageLevel } from "@/lib/labour/laborCost";
import { activeCollectiveAgreementFilter } from "./bargaining";
import { evaluateBargainingPackage } from "./rules/bargainingPackage";
import { collectiveAgreementsCollection } from "@/lib/db/repositories/collectiveAgreements";

export interface CollectiveAgreementEffects {
  wageFloorBySectorId: Map<string, number>;
  noStrikeProtectedSectorIds: Set<string>;
  /** Non-wage package labor-cost multiplier per covered sector (1.0 for standard agreements). */
  packageLaborCostMultiplierBySectorId: Map<string, number>;
  /** Non-wage package productivity multiplier per covered sector (1.0 for standard agreements). */
  packageProductivityMultiplierBySectorId: Map<string, number>;
  /** Non-wage package morale bonus per covered sector (0 for standard agreements). */
  packageMoraleDeltaBySectorId: Map<string, number>;
}

/**
 * Load the enforceable part of active agreements once for the corporation
 * turn. Defensive max selection makes overlapping legacy rows deterministic.
 */
export async function loadCollectiveAgreementEffects(
  db: Db,
  currentTurn: number
): Promise<CollectiveAgreementEffects> {
  const agreements = await collectiveAgreementsCollection(db)
    .find(
      {
        ...activeCollectiveAgreementFilter(currentTurn),
      },
      {
        projection: {
          sectorIds: 1,
          wageLevel: 1,
          pensionContributionRate: 1,
          benefitsTier: 1,
          workweekHours: 1,
          severanceWeeks: 1,
          noStrikeUntilTurn: 1,
        },
      }
    )
    .toArray();

  const wageFloorBySectorId = new Map<string, number>();
  const noStrikeProtectedSectorIds = new Set<string>();
  const packageLaborCostMultiplierBySectorId = new Map<string, number>();
  const packageProductivityMultiplierBySectorId = new Map<string, number>();
  const packageMoraleDeltaBySectorId = new Map<string, number>();

  for (const agreement of agreements) {
    const wageFloor = clampWageLevel(agreement.wageLevel);
    const pkg = evaluateBargainingPackage({
      wageLevel: wageFloor,
      pensionContributionRate: agreement.pensionContributionRate,
      benefitsTier: agreement.benefitsTier,
      workweekHours: agreement.workweekHours,
      severanceWeeks: agreement.severanceWeeks,
    });
    for (const sectorId of agreement.sectorIds) {
      const key = sectorId.toString();
      wageFloorBySectorId.set(key, Math.max(wageFloorBySectorId.get(key) ?? 0, wageFloor));
      const prevCostMult = packageLaborCostMultiplierBySectorId.get(key);
      packageLaborCostMultiplierBySectorId.set(
        key,
        prevCostMult === undefined
          ? pkg.laborCostMultiplier
          : Math.max(prevCostMult, pkg.laborCostMultiplier)
      );
      const prevProdMult = packageProductivityMultiplierBySectorId.get(key);
      packageProductivityMultiplierBySectorId.set(
        key,
        prevProdMult === undefined
          ? pkg.productivityMultiplier
          : Math.max(prevProdMult, pkg.productivityMultiplier)
      );
      const prevMorale = packageMoraleDeltaBySectorId.get(key);
      packageMoraleDeltaBySectorId.set(
        key,
        prevMorale === undefined ? pkg.moraleDelta : Math.max(prevMorale, pkg.moraleDelta)
      );
      if (currentTurn < agreement.noStrikeUntilTurn) noStrikeProtectedSectorIds.add(key);
    }
  }
  return {
    wageFloorBySectorId,
    noStrikeProtectedSectorIds,
    packageLaborCostMultiplierBySectorId,
    packageProductivityMultiplierBySectorId,
    packageMoraleDeltaBySectorId,
  };
}
