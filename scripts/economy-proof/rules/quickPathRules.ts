/** Reads the small model's answer as the same figures a played turn gives. */
import type { ForecastTurn } from "./changeRules";

interface Good {
  asked: number;
  delivered: number;
  price: number;
}
interface ModelTurn {
  turn: number;
  goods: Record<string, Good>;
  /** Sales, inputs used, wages and site costs. */
  industries: Record<string, [number, number, number, number]>;
}
export interface ModelAnswer {
  /** The turn the game played, which the model starts from. */
  from: ModelTurn;
  steps: ModelTurn[];
}

function metricsOf({ goods, industries }: ModelTurn): Record<string, number> {
  const metrics: Record<string, number> = {};
  let sales = 0;
  let wages = 0;
  for (const [industry, books] of Object.entries(industries)) {
    sales += books[0];
    wages += books[2];
    metrics[`level.revenue:${industry}`] = books[0];
  }
  metrics["level.revenue"] = sales;
  metrics["level.wages"] = wages;
  for (const [good, { asked, delivered, price }] of Object.entries(goods)) {
    if (price > 0) metrics[`level.price:${good}`] = price;
    if (asked > 0) metrics[`share.fill:${good}`] = Math.min(1, delivered / asked);
  }
  return metrics;
}

export const quickTurns = ({ from, steps }: ModelAnswer): ForecastTurn[] =>
  [from, ...steps].map((step) => ({ turn: step.turn, metrics: metricsOf(step) }));
