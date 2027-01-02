/**
 * Rules every solved market must obey, whatever the balance settings. A quick
 * check pushes the economy to extremes and looks for one that breaks.
 */
import { proveCeiling } from "./rules/ceilingRules";
import type { LimitInputs } from "./limits";
import type { MarketResult, MarketTurn } from "./marketTurn";

const TOLERANCE = 1e-9;

export function marketFaults(
  turn: MarketTurn,
  result: MarketResult,
  { model, delivered }: LimitInputs
): string[] {
  const faults: string[] = [];
  const opening = new Map(turn.input.accounts.map((account) => [account.id, account.cash]));
  let before = 0;
  let after = 0;
  let moved = 0;
  let overdrawn = 0;
  for (const cash of opening.values()) before += cash;
  for (const account of result.accounts) {
    after += account.cash;
    const start = opening.get(account.id) ?? 0;
    moved += Math.abs(account.cash - start);
    if (account.cash < Math.min(0, start) - 0.01) overdrawn++;
  }
  const drift = Math.abs(after - before) / Math.max(1, before, moved);
  if (!(drift <= TOLERANCE)) faults.push(`Money appeared or vanished: ${drift.toExponential(1)}`);
  if (overdrawn > 0) faults.push(`${overdrawn} accounts were pushed below zero`);

  const plans = new Map(turn.input.producers.map((plan) => [plan.id, plan]));
  let overCapacity = 0;
  let broken = 0;
  let negative = 0;
  const made = new Map<string, number>();
  const add = (good: string, units: number) => made.set(good, (made.get(good) ?? 0) + units);
  for (const row of result.producers) {
    const plan = plans.get(row.id);
    if (![row.producedUnits, row.revenue, row.profit, row.labourPaid].every(Number.isFinite))
      broken++;
    if (row.producedUnits < 0 || row.inputStock.some((stock) => stock.units < 0)) negative++;
    if (!plan || plan.store) continue;
    const most = plan.capacityUnits * plan.activeFraction * plan.outputMultiplier;
    if (row.producedUnits > most * (1 + TOLERANCE) + TOLERANCE) overCapacity++;
    for (const output of plan.outputs)
      add(output.commodity, row.producedUnits * output.unitsPerOutput);
    for (const stock of plan.outputStock) add(stock.commodity, stock.units);
  }
  if (broken > 0) faults.push(`${broken} plants reported a figure that is not a number`);
  if (negative > 0) faults.push(`${negative} plants made or hold less than nothing`);
  if (overCapacity > 0) faults.push(`${overCapacity} plants made more than their capacity`);

  const { input } = turn;
  for (const offers of [input.externalOffers, input.residualOffers, input.residualBoostOffers])
    for (const offer of offers ?? []) add(offer.commodity, offer.units);
  const got = new Map<string, number>();
  for (const row of result.orderOutcomes)
    got.set(row.commodity, (got.get(row.commodity) ?? 0) + row.deliveredUnits);
  for (const [good, units] of got)
    if (units > (made.get(good) ?? 0) * (1 + 1e-6) + 1e-6)
      faults.push(`More ${good} was delivered than existed`);

  // The ceiling is a theorem about this market, so beating it means one of the two is wrong.
  const ceiling = proveCeiling(model, { deliver: model.goods.map(() => 1), make: () => 0 });
  const real = delivered.reduce((sum, value) => sum + value, 0);
  if (real > ceiling.value * (1 + 1e-6)) faults.push("Buyers got more than the proved ceiling");
  return faults;
}
