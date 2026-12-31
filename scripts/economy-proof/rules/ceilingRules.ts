/**
 * The most an economy's plants could deliver, whatever prices do. Pure.
 *
 * Everything is counted in value at reference prices, per turn. A plant runs at
 * up to its capacity. Short of an input it still runs, losing that input's share
 * of its recipe cost (makeDoRules), and inputs under 5% of recipe cost never hold
 * it back. All markets are pooled into one, companies never run out of cash and
 * nobody refuses a price, so a real turn can only do worse than this.
 *
 * `ceilingAt` is the proof. For ANY prices it is given, the figure it returns is
 * at or above the true maximum (weak duality), and it uses every plant's own
 * recipe. `findPrices` only searches for prices that make the figure tight, so a
 * mistake there can make a ceiling loose but never false.
 */

export interface PlantRecipe {
  /** Plants of one recipe, such as "energy/gas_fired". */
  group: string;
  /** Units a full run makes. */
  capacity: number;
  /** Value of each good made per unit of run. */
  outputs: readonly { good: number; value: number }[];
  /** Inputs that hold the plant back, with their share of recipe cost. */
  inputs: readonly { good: number; value: number; share: number }[];
}

export interface CeilingModel {
  goods: readonly string[];
  /** Value available per turn without running a plant: outside sellers, and stock spread over the horizon. */
  supply: readonly number[];
  /** Value households, governments and other final buyers ordered per turn. */
  orders: readonly number[];
  plants: readonly PlantRecipe[];
}

/** What is being maximised: value delivered to final buyers, value made by plants, or a mix. */
export interface Aim {
  /** Weight per good on final deliveries. */
  deliver: readonly number[];
  /** Weight on the value a recipe group makes. */
  make: (group: string) => number;
}

/** More inputs than this would make the search slow. Dropping the smallest only raises a ceiling. */
const MOST_INPUTS = 10;

export function keepLargestInputs<T extends { share: number }>(inputs: readonly T[]): T[] {
  return [...inputs].sort((a, b) => b.share - a.share).slice(0, MOST_INPUTS);
}

const madeValue = (plant: PlantRecipe) => plant.outputs.reduce((sum, row) => sum + row.value, 0);

interface BestRun {
  gain: number;
  /** Bit k set: input k is not used at all. */
  without: number;
}

/**
 * The best a plant can earn per unit of capacity at these prices. Output is linear
 * in how well each input is filled and use is concave in it, so the best choice
 * always has each input either full or absent.
 */
function bestRun(plant: PlantRecipe, prices: Float64Array, aim: Aim): BestRun {
  let earned = aim.make(plant.group) * madeValue(plant);
  for (const row of plant.outputs) earned += row.value * prices[row.good];
  const { inputs } = plant;
  let gain = 0;
  let without = -1;
  const visit = (k: number, output: number, margin: number, mask: number) => {
    if (k === inputs.length) {
      const total = output * margin;
      if (total > gain) {
        gain = total;
        without = mask;
      }
      return;
    }
    const input = inputs[k];
    visit(k + 1, output, margin - input.value * prices[input.good], mask);
    if (output > input.share) visit(k + 1, output - input.share, margin, mask | (1 << k));
  };
  visit(0, 1, earned, 0);
  return { gain, without };
}

export interface Ceiling {
  value: number;
  /** Value one more unit of value of each good would add at most. */
  prices: number[];
  /** Value each recipe group's whole capacity contributes at these prices. */
  capacityWorth: Record<string, number>;
}

/** A figure no run of these plants can beat, proved by the given prices. */
export function ceilingAt(model: CeilingModel, aim: Aim, prices: readonly number[]): Ceiling {
  const price = Float64Array.from(prices, (p) => (Number.isFinite(p) ? Math.max(0, p) : 0));
  let value = 0;
  model.goods.forEach((_, g) => {
    value += price[g] * model.supply[g] + model.orders[g] * Math.max(0, aim.deliver[g] - price[g]);
  });
  const capacityWorth: Record<string, number> = {};
  for (const plant of model.plants) {
    const worth = plant.capacity * bestRun(plant, price, aim).gain;
    value += worth;
    capacityWorth[plant.group] = (capacityWorth[plant.group] ?? 0) + worth;
  }
  return { value, prices: [...price], capacityWorth };
}

/** One average plant per group, so the search for prices stays small. */
export function averagePlants(plants: readonly PlantRecipe[]): PlantRecipe[] {
  const groups = new Map<string, PlantRecipe[]>();
  for (const plant of plants) {
    if (!(plant.capacity > 0)) continue;
    const rows = groups.get(plant.group);
    if (rows) rows.push(plant);
    else groups.set(plant.group, [plant]);
  }
  return [...groups].map(([group, rows]) => {
    const capacity = rows.reduce((sum, row) => sum + row.capacity, 0);
    const outputs = new Map<number, number>();
    const inputs = new Map<number, { value: number; share: number }>();
    for (const row of rows) {
      const part = row.capacity / capacity;
      for (const o of row.outputs) outputs.set(o.good, (outputs.get(o.good) ?? 0) + o.value * part);
      for (const i of row.inputs) {
        const total = inputs.get(i.good) ?? { value: 0, share: 0 };
        inputs.set(i.good, {
          value: total.value + i.value * part,
          share: total.share + i.share * part,
        });
      }
    }
    return {
      group,
      capacity,
      outputs: [...outputs].map(([good, value]) => ({ good, value })),
      inputs: keepLargestInputs([...inputs].map(([good, row]) => ({ good, ...row }))),
    };
  });
}

interface Column {
  gain: number;
  rows: readonly (readonly [row: number, amount: number])[];
}

/**
 * Finds the best plan for the average plants, and the prices that prove it, with a
 * revised simplex that makes each plant's columns only when they are worth using.
 */
export function findPrices(
  model: CeilingModel,
  aim: Aim,
  mostSteps = 4000
): { prices: number[]; reached: number; finished: boolean } {
  const plants = averagePlants(model.plants);
  const goods = model.goods.length;
  // Rows: one per good, one per group's capacity, one per final order.
  const size = goods + plants.length + goods;
  const left = new Float64Array(size);
  model.supply.forEach((units, g) => (left[g] = units));
  plants.forEach((plant, p) => (left[goods + p] = plant.capacity));
  model.orders.forEach((units, g) => (left[goods + plants.length + g] = units));
  const inverse = Array.from({ length: size }, (_, i) => {
    const row = new Float64Array(size);
    row[i] = 1;
    return row;
  });
  const gains = new Float64Array(size);
  const dual = new Float64Array(size);
  const scale = Math.max(1, ...left);
  const small = 1e-9;
  let stalled = 0;
  let finished = false;

  const runColumn = (p: number, without: number): Column => {
    const plant = plants[p];
    let output = 1;
    plant.inputs.forEach((input, k) => {
      if (without & (1 << k)) output -= input.share;
    });
    const net = new Map<number, number>();
    for (const row of plant.outputs)
      net.set(row.good, (net.get(row.good) ?? 0) - row.value * output);
    plant.inputs.forEach((input, k) => {
      if (!(without & (1 << k)))
        net.set(input.good, (net.get(input.good) ?? 0) + input.value * output);
    });
    return {
      gain: aim.make(plant.group) * madeValue(plant) * output,
      rows: [...net, [goods + p, 1] as const],
    };
  };

  const enter = (): Column | null => {
    let best: Column | null = null;
    let bestGain = small;
    // After a long stall take the first useful column, which cannot cycle for long.
    const settle = stalled > 200;
    for (let g = 0; g < goods; g++) {
      const row = goods + plants.length + g;
      const gain = aim.deliver[g] - dual[g] - dual[row];
      if (gain > bestGain) {
        bestGain = gain;
        best = {
          gain: aim.deliver[g],
          rows: [
            [g, 1],
            [row, 1],
          ],
        };
        if (settle) return best;
      }
    }
    for (let p = 0; p < plants.length; p++) {
      const { gain, without } = bestRun(plants[p], dual, aim);
      const net = gain - dual[goods + p];
      if (without >= 0 && net > bestGain) {
        bestGain = net;
        best = runColumn(p, without);
        if (settle) return best;
      }
    }
    // A slack may have to come back when a price has turned negative.
    for (let i = 0; i < size; i++)
      if (-dual[i] > bestGain) {
        bestGain = -dual[i];
        best = { gain: 0, rows: [[i, 1]] };
      }
    return best;
  };

  for (let step = 0; step < mostSteps; step++) {
    dual.fill(0);
    for (let i = 0; i < size; i++) {
      if (gains[i] === 0) continue;
      const row = inverse[i];
      for (let j = 0; j < size; j++) dual[j] += gains[i] * row[j];
    }
    const column = enter();
    if (!column) {
      finished = true;
      break;
    }
    const direction = new Float64Array(size);
    for (let i = 0; i < size; i++)
      for (const [row, amount] of column.rows) direction[i] += inverse[i][row] * amount;
    let leave = -1;
    let ratio = Infinity;
    for (let i = 0; i < size; i++) {
      if (!(direction[i] > small)) continue;
      const next = Math.max(0, left[i]) / direction[i];
      if (next < ratio - small || (next <= ratio + small && direction[i] > direction[leave])) {
        ratio = Math.min(next, ratio);
        leave = i;
      }
    }
    if (leave < 0) break;
    stalled = ratio * scale > small ? 0 : stalled + 1;
    const pivot = direction[leave];
    const chosen = inverse[leave];
    for (let j = 0; j < size; j++) chosen[j] /= pivot;
    left[leave] = Math.max(0, left[leave]) / pivot;
    for (let i = 0; i < size; i++) {
      if (i === leave || direction[i] === 0) continue;
      const by = direction[i];
      const row = inverse[i];
      for (let j = 0; j < size; j++) row[j] -= by * chosen[j];
      left[i] -= by * left[leave];
    }
    gains[leave] = column.gain;
  }
  let reached = 0;
  for (let i = 0; i < size; i++) reached += gains[i] * Math.max(0, left[i]);
  return { prices: [...dual.slice(0, goods)].map((p) => Math.max(0, p)), reached, finished };
}

export interface ProvedCeiling extends Ceiling {
  /** The best plan found for average plants. The true maximum lies near or above it, never above `value`. */
  reached: number;
}

export function proveCeiling(model: CeilingModel, aim: Aim): ProvedCeiling {
  const found = findPrices(model, aim);
  return { ...ceilingAt(model, aim, found.prices), reached: found.reached };
}
