/** One unit of wear is one turn of actual output 25% above its neutral plan. */
const EXCESS_FOR_ONE_WEAR = 0.25;
export const MAX_PRODUCTION_WEAR = 12;
const FREE_PRODUCTION_WEAR = 3;
const MAX_MAINTENANCE_SHARE = 0.1;

export interface OverproductionMaintenancePlan {
  openingWear: number;
  neutralOutput: number;
}

export interface OverproductionMaintenanceReading {
  wear: number;
  cost: number;
}

export function productionMaintenance(
  plan: OverproductionMaintenancePlan,
  producedUnits: number,
  runningCost: number
): OverproductionMaintenanceReading {
  const openingWear = Math.min(MAX_PRODUCTION_WEAR, Math.max(0, plan.openingWear));
  // A cut run may have been planned above normal but landed below it. A small
  // tolerance prevents float noise around the neutral plan from adding wear.
  const excess = plan.neutralOutput > 0 ? producedUnits / plan.neutralOutput - 1 : 0;
  const wear =
    excess > 1e-9
      ? Math.min(MAX_PRODUCTION_WEAR, openingWear + excess / EXCESS_FOR_ONE_WEAR)
      : Math.max(0, openingWear - 1);
  const chargeShare =
    (MAX_MAINTENANCE_SHARE * Math.max(0, openingWear - FREE_PRODUCTION_WEAR)) /
    (MAX_PRODUCTION_WEAR - FREE_PRODUCTION_WEAR);
  return { wear, cost: producedUnits > 0 ? Math.max(0, runningCost) * chargeShare : 0 };
}
