/** Rolls a saved market forward turn by turn: stock, cash, prices and finished builds carry over. */
import { bookPressure } from "@/lib/market/producerMarket/shortageGrowthRules";
import { nextPostureAnchors } from "@/lib/market/producerMarket/postureAnchorRules";
import { expectedUnitRevenue } from "@/lib/market/producerMarket/salesAdvanceRules";
import { laneKeyOf } from "@/lib/market/producerMarket/laneKey";
import { countryBookPressure } from "@/lib/market/producerMarket/shortageAskRules";
import { summarizeMarket } from "./marketSolve";
import { marketInputOf, type MarketInput, type MarketResult, type MarketTurn } from "./marketTurn";
import { growthFromBuilds, type BuildOrderRow } from "./rules/pathRules";

type Plan = MarketInput["producers"][number];
type Settled = MarketResult["producers"][number];

export interface PathStep {
  turn: number;
  prices: Record<string, number>;
  /** Share of what buyers asked for that arrived, by good. */
  filled: Record<string, number>;
}

/** The same plant next turn: what it kept, what it sold, what it asked, and what finished building. */
function nextPlan(plan: Plan, last: Settled, lanes: Record<string, number>, growth: number): Plan {
  const by = 1 + growth;
  const history = Object.fromEntries(
    last.products.map((row) => [`${row.commodity}|${row.book}`, row])
  );
  const each = <T>(read: (row: Settled["products"][number]) => T) =>
    Object.fromEntries(Object.entries(history).map(([key, row]) => [key, read(row)]));
  const next: Plan = {
    ...plan,
    capacityUnits: plan.capacityUnits * by,
    labourCost: plan.labourCost * by,
    otherOperatingCost: plan.otherOperatingCost * by,
    inputStock: last.inputStock,
    outputStock: last.outputStock,
    askBracketByOutput: Object.fromEntries(
      Object.entries(history)
        .filter(([, row]) => row.askingUnitPrice > 0)
        .map(([key, row]) => [
          key,
          {
            ask: row.askingUnitPrice,
            soldUnits: row.deliveredUnits,
            offeredUnits: row.offeredUnits,
            ...(row.askBracket ? { bracket: row.askBracket } : {}),
          },
        ])
    ),
  };
  if (plan.idleOperatingCost !== undefined) next.idleOperatingCost = plan.idleOperatingCost * by;
  if (plan.reserveEligibleUpkeep !== undefined)
    next.reserveEligibleUpkeep = plan.reserveEligibleUpkeep * by;
  if (plan.recentSoldUnits !== undefined) next.recentSoldUnits = last.deliveredUnits;
  if (plan.recentSoldByOutput) next.recentSoldByOutput = each((row) => row.deliveredUnits);
  if (plan.recentOfferedByOutput) next.recentOfferedByOutput = each((row) => row.offeredUnits);
  if (plan.recentAskByOutput) next.recentAskByOutput = each((row) => row.askingUnitPrice);
  const revenue = expectedUnitRevenue(
    plan.outputs,
    last.products as Parameters<typeof expectedUnitRevenue>[1],
    lanes
  );
  if (revenue > 0) next.expectedUnitRevenue = revenue;
  else delete next.expectedUnitRevenue;
  if (last.restartProbeFailures) next.restartProbeFailures = last.restartProbeFailures;
  else delete next.restartProbeFailures;
  return next;
}

function nextTurn(
  turn: MarketTurn,
  result: MarketResult,
  growth: ReadonlyMap<string, number>
): MarketTurn {
  const lanes: Record<string, number> = {};
  for (const row of result.prices)
    if (row.units > 0 && row.value > 0)
      lanes[laneKeyOf(row.commodity, row.book)] = row.value / row.units;
  const settled = new Map(result.producers.map((row) => [row.id, row]));
  const { input } = turn;
  const home = countryBookPressure(result.countryBooks ?? []);
  return {
    ...turn,
    input: {
      ...input,
      turn: input.turn + 1,
      producers: input.producers.map((plan) => {
        const last = settled.get(plan.id);
        const label = turn.plants[plan.id]?.id ?? plan.id;
        return last ? nextPlan(plan, last, lanes, growth.get(label) ?? 0) : plan;
      }),
      // Wages, tax, dividends and loans refill wallets between markets. Holding opening cash
      // steady follows the real game far better than letting the market alone drain it.
      clearingPriceByLane: lanes,
      postureAnchorByLane: nextPostureAnchors(input.postureAnchorByLane, lanes),
      ...(input.shortageAsk
        ? {
            shortageAsk: {
              ...input.shortageAsk,
              pressureByLane: bookPressure(result.orderOutcomes),
              ...(home ? { countryPressureByCountryCommodity: home } : {}),
            },
          }
        : {}),
    },
  };
}

/** Prices and fills for each turn from the saved one onwards. */
export function followMarket(
  solve: (input: MarketInput) => MarketResult,
  saved: MarketTurn,
  turns: number,
  builds: readonly BuildOrderRow[],
  readAt: number,
  onStep: (step: PathStep) => void = () => {}
): PathStep[] {
  const steps: PathStep[] = [];
  let now = saved;
  for (let i = 0; i <= turns; i++) {
    const result = solve(marketInputOf(now));
    const { goods } = summarizeMarket(now, result);
    const names = Object.keys(goods);
    const step: PathStep = {
      turn: now.input.turn,
      prices: Object.fromEntries(
        names.filter((name) => goods[name].price).map((name) => [name, goods[name].price!])
      ),
      filled: Object.fromEntries(
        names
          .filter((name) => goods[name].requested > 0)
          .map((name) => [name, Math.min(1, goods[name].delivered / goods[name].requested)])
      ),
    };
    steps.push(step);
    onStep(step);
    if (i < turns)
      now = nextTurn(
        now,
        result,
        growthFromBuilds(builds, now.input.turn, now.input.turn + 1, readAt)
      );
  }
  return steps;
}
