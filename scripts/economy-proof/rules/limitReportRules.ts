/** Turns ceilings into the shares, bottlenecks and sentences a limits check reports. Pure. */
import { proveCeiling, type Aim, type CeilingModel, type PlantRecipe } from "./ceilingRules";

export interface GoodLimit {
  good: string;
  /** Final orders that could be filled at most if the whole economy worked for this good. */
  mostFilled: number;
  /** Everything a turn can supply with every plant running full, over everything it would then use. */
  coverage: number;
}

export interface Bottleneck {
  name: string;
  kind: "good" | "capacity";
  /** Most that 10% more of it could add to the share of orders filled. */
  addsAtMost: number;
}

export interface Limits {
  horizon: number;
  /** Final orders that could be filled at once, by value. */
  mostOrdersFilled: number;
  /** Plant capacity that could run at once, by value of output. */
  mostCapacityRun: number;
  /** How far each headline ceiling may sit above the best plan found. */
  slack: { orders: number; capacity: number };
  goods: GoodLimit[];
  bottlenecks: Bottleneck[];
  /** Capacity of each sector that could run if everything else worked for it. */
  sectors: Record<string, number>;
}

const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);
const sectorOf = (group: string) => group.split("/")[0];
const value = (plant: PlantRecipe) =>
  plant.capacity * plant.outputs.reduce((sum, row) => sum + row.value, 0);

/** `everyInput` counts minor inputs too; the ceilings leave them out because plants can run without them. */
export function findLimits(
  model: CeilingModel,
  horizon: number,
  everyInput: readonly number[]
): Limits {
  const none: Aim["make"] = () => 0;
  const ordered = total(model.orders);
  const capacity = total(model.plants.map(value));
  const all = model.goods.map(() => 1);
  const nothing = model.goods.map(() => 0);
  const orders = proveCeiling(model, { deliver: all, make: none });
  const running = proveCeiling(model, { deliver: nothing, make: () => 1 });
  const share = (part: number, whole: number) => (whole > 0 ? Math.min(1, part / whole) : 1);

  const made = [...model.supply];
  for (const plant of model.plants)
    for (const row of plant.outputs) made[row.good] += plant.capacity * row.value;
  const goods = model.goods.flatMap((good, g): GoodLimit[] => {
    const use = model.orders[g] + everyInput[g];
    if (!(use > 0)) return [];
    const aim = { deliver: nothing.map((_, k) => (k === g ? 1 : 0)), make: none };
    return [
      {
        good,
        mostFilled:
          model.orders[g] > 0 ? share(proveCeiling(model, aim).value, model.orders[g]) : 1,
        coverage: made[g] / use,
      },
    ];
  });

  const bottlenecks: Bottleneck[] = [
    ...model.goods.map((name, g) => ({
      name,
      kind: "good" as const,
      addsAtMost: ordered > 0 ? (0.1 * made[g] * orders.prices[g]) / ordered : 0,
    })),
    ...Object.entries(orders.capacityWorth).map(([name, worth]) => ({
      name,
      kind: "capacity" as const,
      addsAtMost: ordered > 0 ? (0.1 * worth) / ordered : 0,
    })),
  ]
    .filter((row) => row.addsAtMost > 1e-6)
    .sort((a, b) => b.addsAtMost - a.addsAtMost);

  const sectors: Record<string, number> = {};
  for (const sector of new Set(model.plants.map((plant) => sectorOf(plant.group)))) {
    const own = total(model.plants.filter((p) => sectorOf(p.group) === sector).map(value));
    const aim = {
      deliver: nothing,
      make: (group: string) => (sectorOf(group) === sector ? 1 : 0),
    };
    sectors[sector] = share(proveCeiling(model, aim).value, own);
  }
  return {
    horizon,
    mostOrdersFilled: share(orders.value, ordered),
    mostCapacityRun: share(running.value, capacity),
    slack: {
      orders: ordered > 0 ? Math.max(0, orders.value - orders.reached) / ordered : 0,
      capacity: capacity > 0 ? Math.max(0, running.value - running.reached) / capacity : 0,
    },
    goods,
    bottlenecks,
    sectors,
  };
}
