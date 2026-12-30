/**
 * Whole-plant build progress. The sector build panel, the Operations table
 * and the build dialog all count plants through this one function, so
 * "N of M built" reads the same everywhere. A plant counts as built only when
 * all of it has arrived; a plant a third done is still being built.
 */
export interface PlantBuildOrderUnits {
  /** Capacity units on this order. */
  unitsOrdered: number;
  /** Capacity units delivered as of the last settled turn. */
  unitsDelivered: number;
  /** Plant quantum stamped when the order was placed (e.g. pre-1.24 orders). */
  plantUnits?: number;
}

export interface PlantBuildProgress {
  ordered: number;
  built: number;
  building: number;
}

const EPSILON = 1e-9;

/** Size of one plant for this order: its stamped quantum when valid, else the sector's current size. */
export function orderPlantUnitSize(
  order: Pick<PlantBuildOrderUnits, "plantUnits">,
  fallbackUnitsPerPlant: number
): number {
  const stamped = order.plantUnits;
  if (typeof stamped === "number" && Number.isFinite(stamped) && stamped > 0) {
    return Math.max(1, stamped);
  }
  return Math.max(1, fallbackUnitsPerPlant);
}

/** Whole plants one order buys: at least one when anything is ordered. */
function orderedPlants(unitsOrdered: number, unitsPerPlant: number): number {
  if (!Number.isFinite(unitsOrdered) || unitsOrdered <= 0) return 0;
  return Math.max(1, Math.floor(unitsOrdered / unitsPerPlant + EPSILON));
}

export function plantBuildProgress(
  orders: readonly PlantBuildOrderUnits[],
  unitsPerPlant: number
): PlantBuildProgress {
  let ordered = 0;
  let built = 0;
  for (const order of orders) {
    const size = orderPlantUnitSize(order, unitsPerPlant);
    const plants = orderedPlants(order.unitsOrdered, size);
    if (plants <= 0) continue;
    const arrived = Math.max(0, Number.isFinite(order.unitsDelivered) ? order.unitsDelivered : 0);
    ordered += plants;
    built += Math.min(plants, Math.floor(arrived / size + EPSILON));
  }
  return { ordered, built, building: ordered - built };
}

/**
 * A plant count rounded from capacity counts a plant that is more than half
 * delivered. The build list counts whole plants only, so a header showing the
 * rounded figure beside "N of M built" disagrees by one. This removes the
 * partly delivered plant the rounding added.
 */
export function wholeBuiltPlantCount(
  roundedCount: number,
  orders: readonly PlantBuildOrderUnits[],
  unitsPerPlant: number
): number {
  const size = Math.max(1, unitsPerPlant);
  let partial = 0;
  for (const order of orders) {
    const plants = orderedPlants(order.unitsOrdered, size);
    if (plants <= 0) continue;
    const arrived = Math.max(0, Number.isFinite(order.unitsDelivered) ? order.unitsDelivered : 0);
    const inPlants = arrived / size;
    if (inPlants >= plants) continue;
    partial += inPlants - Math.floor(inPlants + EPSILON);
  }
  return Math.max(0, roundedCount - Math.round(partial));
}
