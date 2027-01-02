/** Solves a saved market turn and reads the figures a quick check compares. */
import { basePrice } from "./basePrice";
import { marketInputOf, type MarketInput, type MarketResult, type MarketTurn } from "./marketTurn";
import { limitInputs, limitsOf } from "./limits";
import { marketFaults } from "./marketFaults";
import type { Limits } from "./rules/limitReportRules";
import { changeMarket, type MarketChange } from "./rules/marketChangeRules";
import { fillFigures, type GoodSummary, type MarketSummary } from "./rules/marketSummaryRules";

export function summarizeMarket(turn: MarketTurn, result: MarketResult): MarketSummary {
  const households = new Set((turn.input.households ?? []).map((row) => row.accountId));
  const goods: Record<string, GoodSummary> = {};
  const sold: Record<string, { units: number; value: number }> = {};
  let askedValue = 0;
  let gotValue = 0;
  for (const row of result.orderOutcomes) {
    const good = (goods[row.commodity] ??= { requested: 0, delivered: 0, price: null });
    // Spillover re-orders spend an order that already failed, so they are not new demand.
    const asked = row.requestedUnits - (row.spilloverRequestedUnits ?? 0);
    good.requested += asked;
    good.delivered += row.deliveredUnits;
    if (households.has(row.accountId)) {
      askedValue += asked * basePrice(row.commodity);
      gotValue += row.deliveredUnits * basePrice(row.commodity);
    }
  }
  const labelled = turn.plants;
  const madeBySector: Record<string, number> = {};
  let capacityValue = 0;
  let madeValue = 0;
  let revenue = 0;
  let profit = 0;
  let wages = 0;
  const plans = new Map(turn.input.producers.map((plan) => [plan.id, plan]));
  for (const row of result.producers) {
    const plan = plans.get(row.id);
    revenue += row.revenue;
    profit += row.profit;
    wages += row.labourPaid;
    const sector = labelled[row.id]?.sectorType ?? "unknown";
    madeBySector[sector] = (madeBySector[sector] ?? 0) + row.producedUnits;
    for (const product of row.products) {
      const total = (sold[product.commodity] ??= { units: 0, value: 0 });
      total.units += product.soldUnits;
      total.value += product.revenue;
    }
    if (!plan || plan.store) continue;
    const unitValue = plan.outputs.reduce(
      (sum, output) => sum + output.unitsPerOutput * basePrice(output.commodity),
      0
    );
    capacityValue += plan.capacityUnits * plan.activeFraction * plan.outputMultiplier * unitValue;
    madeValue += row.producedUnits * unitValue;
  }
  for (const [name, total] of Object.entries(sold))
    if (goods[name] && total.units > 0) goods[name].price = total.value / total.units;
  const cash = (rows: readonly { cash: number }[]) => rows.reduce((sum, row) => sum + row.cash, 0);
  const before = cash(turn.input.accounts);
  return {
    goods,
    capacityUsed: capacityValue > 0 ? madeValue / capacityValue : 0,
    madeBySector,
    revenue,
    profit,
    wages,
    householdFill: askedValue > 0 ? gotValue / askedValue : 1,
    ...fillFigures(goods),
    cashDrift: before > 0 ? cash(result.accounts) / before - 1 : 0,
  };
}

export interface SolvedMarket {
  summary: MarketSummary;
  /** Proved ceilings on this market, or null when only the figures were wanted. */
  limits: Limits | null;
  /** Rules that must hold in every market and did not. Empty is the only pass. */
  faults: string[];
  seconds: number;
}

export function readSolvedMarket(
  turn: MarketTurn,
  result: MarketResult,
  horizon: number
): SolvedMarket {
  const now = limitInputs(turn, 1);
  return {
    summary: summarizeMarket(turn, result),
    limits: horizon > 0 ? limitsOf(turn, horizon) : null,
    faults: marketFaults(turn, result, now),
    seconds: 0,
  };
}

export function solveMarket(
  solve: (input: MarketInput) => MarketResult,
  saved: MarketTurn,
  change: MarketChange | null,
  horizon: number
): SolvedMarket {
  const input = change ? changeMarket(saved.input, saved.plants, change) : saved.input;
  const started = performance.now();
  const result = solve(marketInputOf({ ...saved, input }));
  const seconds = Math.round(performance.now() - started) / 1000;
  return { ...readSolvedMarket({ ...saved, input, outcome: result }, result, horizon), seconds };
}
