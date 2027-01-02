import { describe, expect, it } from "vitest";
import {
  ceilingAt,
  findPrices,
  proveCeiling,
  type Aim,
  type CeilingModel,
  type PlantRecipe,
} from "./ceilingRules";

const none: Aim["make"] = () => 0;

/** Mine makes fuel, mill turns one fuel into two steel, buyers want steel. */
const chain = (fuel: number, stock = 0): CeilingModel => ({
  goods: ["fuel", "steel"],
  supply: [stock, 0],
  orders: [0, 100],
  plants: [
    { group: "mine", capacity: fuel, outputs: [{ good: 0, value: 1 }], inputs: [] },
    {
      group: "mill",
      capacity: 100,
      outputs: [{ good: 1, value: 2 }],
      inputs: [{ good: 0, value: 1, share: 1 }],
    },
  ],
});
const wantSteel: Aim = { deliver: [0, 1], make: none };

function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function randomModel(next: () => number): CeilingModel {
  const goods = 5;
  const list = <T>(count: number, make: (i: number) => T) =>
    Array.from({ length: count }, (_, i) => make(i));
  return {
    goods: list(goods, (i) => `g${i}`),
    supply: list(goods, () => next() * 3),
    orders: list(goods, () => next() * 20),
    plants: list(8, (p): PlantRecipe => {
      const shares = [next(), next()].map((share) => share * 0.5);
      return {
        group: `kind${p % 4}`,
        capacity: next() * 10,
        outputs: [{ good: p % goods, value: 1 + next() }],
        inputs: shares.map((share, k) => ({
          good: (p + k + 1) % goods,
          value: next() * 0.8,
          share,
        })),
      };
    }),
  };
}

describe("ceilings", () => {
  it("is held back by the mine when fuel is short", () => {
    const { value, reached, prices } = proveCeiling(chain(20), wantSteel);
    expect(value).toBeCloseTo(40, 8);
    expect(reached).toBeCloseTo(40, 8);
    // One more fuel makes two more steel.
    expect(prices[0]).toBeCloseTo(2, 8);
  });

  it("is held back by orders once fuel is plentiful", () => {
    expect(proveCeiling(chain(500), wantSteel).value).toBeCloseTo(100, 8);
  });

  it("counts stock on hand as supply", () => {
    expect(proveCeiling(chain(20, 10), wantSteel).value).toBeCloseTo(60, 8);
  });

  it("lets a plant run short of an input at that input's share of its cost", () => {
    const model = chain(0);
    const half: CeilingModel = {
      ...model,
      plants: [{ ...model.plants[1], inputs: [{ good: 0, value: 1, share: 0.25 }] }],
      orders: [0, 1000],
    };
    // No fuel at all costs a quarter of the output, not all of it.
    expect(proveCeiling(half, wantSteel).value).toBeCloseTo(150, 8);
  });

  it("never falls below a plan that can really be carried out, at any prices", () => {
    const next = random(7);
    for (let round = 0; round < 60; round++) {
      const model = randomModel(next);
      const aim: Aim = { deliver: model.goods.map(() => 1), make: none };
      const best = proveCeiling(model, aim);
      // Run every plant at a random rate with every input full, then see what buyers can get.
      const left = [...model.supply];
      let possible = true;
      for (const plant of model.plants) {
        const run = plant.capacity * next() * 0.3;
        for (const row of plant.outputs) left[row.good] += run * row.value;
        for (const row of plant.inputs) left[row.good] -= run * row.value;
      }
      if (left.some((units) => units < 0)) possible = false;
      const delivered = left.reduce((sum, units, g) => sum + Math.min(units, model.orders[g]), 0);
      if (possible) expect(best.value).toBeGreaterThanOrEqual(delivered - 1e-9);
    }
  });

  it("finds prices that leave no gap when plants of a kind are alike", () => {
    const next = random(11);
    for (let round = 0; round < 40; round++) {
      const model = randomModel(next);
      const alike = { ...model, plants: model.plants.slice(0, 4) };
      const aim: Aim = { deliver: model.goods.map(() => 1), make: none };
      const { value, reached } = proveCeiling(alike, aim);
      expect(value - reached).toBeLessThan(1e-6 * Math.max(1, value));
      expect(findPrices(alike, aim).finished).toBe(true);
      // Bad prices make a ceiling loose. They must never make it false.
      const guess = model.goods.map(() => next() * 2);
      expect(ceilingAt(alike, aim, guess).value).toBeGreaterThanOrEqual(reached - 1e-6);
    }
  });
});
