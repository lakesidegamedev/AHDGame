/** Slow changes in how plants work that go on by themselves: learning, ramps and depletion. */

export interface PlantState {
  id: string;
  /** Plants of one group are expected to drift together. */
  group: string;
  /** Share of its capacity the plant plans to run. */
  run: number;
  capacity: number;
  outputMultiplier: number;
  labourCost: number;
  /** Input used per unit made, by good. */
  inputs: Readonly<Record<string, number>>;
}

/** Factors a turn. 1 is no drift. */
export interface Drift {
  output: number;
  labour: number;
  inputs: number;
  capacity: number;
}
export const NO_DRIFT: Drift = { output: 1, labour: 1, inputs: 1, capacity: 1 };
const KINDS = Object.keys(NO_DRIFT) as (keyof Drift)[];
/** A drift seen in a few turns fades this fast, so it cannot run away over a long forecast. */
const DRIFT_KEPT = 0.95;
/** Nothing in the game moves a whole industry faster than this in a turn. */
const MOST = 0.1;

const middle = (values: number[]) => {
  const sorted = values.filter((value) => Number.isFinite(value) && value > 0);
  sorted.sort((a, b) => a - b);
  return sorted.length > 0 ? sorted[Math.floor((sorted.length - 1) / 2)] : 1;
};
const held = (value: number) => Math.min(1 + MOST, Math.max(1 - MOST, value));

function between(before: readonly PlantState[], after: readonly PlantState[]) {
  const last = new Map(before.map((plant) => [plant.id, plant]));
  const seen = new Map<string, Record<keyof Drift, number[]>>();
  const size = new Map<string, { before: number; after: number }>();
  const grow = (group: string, side: "before" | "after", by: number) => {
    const one = size.get(group) ?? { before: 0, after: 0 };
    one[side] += by;
    size.set(group, one);
  };
  for (const plant of before) grow(plant.group, "before", plant.capacity);
  for (const plant of after) {
    grow(plant.group, "after", plant.capacity);
    const was = last.get(plant.id);
    if (!was || !(was.run > 0) || !(plant.run > 0)) continue;
    const rows = seen.get(plant.group) ?? { output: [], labour: [], inputs: [], capacity: [] };
    // What is left once the plant's own choice of how hard to run is taken out.
    const run = plant.run / was.run;
    rows.output.push(plant.outputMultiplier / was.outputMultiplier / run);
    rows.labour.push(plant.labourCost / was.labourCost / run / (plant.capacity / was.capacity));
    for (const [good, units] of Object.entries(plant.inputs))
      rows.inputs.push(units / was.inputs[good]);
    seen.set(plant.group, rows);
  }
  for (const [group, { before: old, after: now }] of size) {
    const rows = seen.get(group);
    if (rows && old > 0) rows.capacity.push(now / old);
  }
  return new Map(
    [...seen].map(([group, rows]) => [
      group,
      Object.fromEntries(KINDS.map((kind) => [kind, held(middle(rows[kind]))])) as unknown as Drift,
    ])
  );
}

/** Each group's drift, averaged over the turns played. The first step of several is settling in. */
export function driftOf(played: readonly (readonly PlantState[])[]): Map<string, Drift> {
  const steps = played.slice(1).map((after, i) => between(played[i], after));
  const used = steps.length > 2 ? steps.slice(1) : steps;
  const groups = new Set(used.flatMap((step) => [...step.keys()]));
  return new Map(
    [...groups].map((group) => {
      const rows = used.flatMap((step) => step.get(group) ?? []);
      const mean = (kind: keyof Drift) =>
        Math.exp(rows.reduce((sum, row) => sum + Math.log(row[kind]), 0) / rows.length);
      return [
        group,
        Object.fromEntries(KINDS.map((kind) => [kind, mean(kind)])) as unknown as Drift,
      ];
    })
  );
}

/** What is left of a drift some turns after the last one it was seen in. */
export const fadedDrift = (drift: Drift, ahead: number): Drift => {
  const kept = DRIFT_KEPT ** Math.max(0, ahead);
  return Object.fromEntries(KINDS.map((kind) => [kind, drift[kind] ** kept])) as unknown as Drift;
};
