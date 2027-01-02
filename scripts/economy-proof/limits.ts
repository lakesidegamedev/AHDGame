/** Reads a saved market turn into the model its limits are proved on. */
import { recipeCostShares } from "@/lib/market/producerMarket/makeDoRules";
import { basePrice } from "./basePrice";
import type { MarketTurn } from "./marketTurn";
import { keepLargestInputs, type CeilingModel, type PlantRecipe } from "./rules/ceilingRules";
import { findLimits, type Limits } from "./rules/limitReportRules";

export interface LimitInputs {
  model: CeilingModel;
  /** Value of every input all plants would use at a full run, minor ones included. */
  everyInput: number[];
  /** What final buyers really got this turn, never more than they ordered. */
  delivered: number[];
}

/**
 * `horizon` is how many turns the answer averages over. Stock on hand is spread
 * across it, which is why an economy can look healthy on turn 2 and still be
 * unable to keep going.
 */
export function limitInputs(turn: MarketTurn, horizon: number): LimitInputs {
  const { input } = turn;
  const goods: string[] = [];
  const index = new Map<string, number>();
  const at = (good: string) => {
    let g = index.get(good);
    if (g === undefined) {
      index.set(good, (g = goods.length));
      goods.push(good);
    }
    return g;
  };
  const supply: number[] = [];
  const orders: number[] = [];
  const everyInput: number[] = [];
  const delivered: number[] = [];
  const add = (list: number[], good: string, units: number) => {
    const g = at(good);
    list[g] = (list[g] ?? 0) + units * basePrice(good);
  };
  const plants: PlantRecipe[] = [];
  const owners = new Set(input.producers.map((plan) => plan.accountId));
  for (const plan of input.producers) {
    for (const row of [...plan.inputStock, ...plan.outputStock])
      add(supply, row.commodity, row.units / horizon);
    // A store makes nothing, and leaving out what it uses can only raise a ceiling.
    if (plan.store) continue;
    const capacity = plan.capacityUnits * plan.activeFraction * plan.outputMultiplier;
    const { shares, minor } = recipeCostShares(plan.inputs, (row) => row.maximumUnitPrice);
    for (const row of plan.inputs) add(everyInput, row.commodity, capacity * row.unitsPerOutput);
    const label = turn.plants[plan.id];
    plants.push({
      group: label ? `${label.sectorType}/${label.strategyId}` : "unknown/unknown",
      capacity,
      outputs: plan.outputs.map((row) => ({
        good: at(row.commodity),
        value: row.unitsPerOutput * basePrice(row.commodity),
      })),
      inputs: keepLargestInputs(
        plan.inputs.flatMap((row, k) =>
          minor[k] || !(row.unitsPerOutput > 0)
            ? []
            : [
                {
                  good: at(row.commodity),
                  value: row.unitsPerOutput * basePrice(row.commodity),
                  share: shares[k],
                },
              ]
        )
      ),
    });
  }
  for (const offers of [input.externalOffers, input.residualOffers, input.residualBoostOffers])
    for (const offer of offers ?? []) add(supply, offer.commodity, offer.units);
  for (const row of turn.outcome.orderOutcomes) {
    if (owners.has(row.accountId)) continue;
    add(orders, row.commodity, row.requestedUnits - (row.spilloverRequestedUnits ?? 0));
    add(delivered, row.commodity, row.deliveredUnits);
  }
  const fill = (list: number[]) => goods.map((_, g) => list[g] ?? 0);
  const ordered = fill(orders);
  return {
    model: { goods, supply: fill(supply), orders: ordered, plants },
    everyInput: fill(everyInput),
    delivered: fill(delivered).map((units, g) => Math.min(units, ordered[g])),
  };
}

export function limitsOf(turn: MarketTurn, horizon: number): Limits {
  const { model, everyInput } = limitInputs(turn, horizon);
  return findLimits(model, horizon, everyInput);
}
