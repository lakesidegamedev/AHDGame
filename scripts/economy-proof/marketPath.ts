/** Rolls a saved market forward turn by turn: stock, cash, prices and finished builds carry over. */
import { sectorCapexBasket } from "@/lib/corporations/rules/capexBom";
import { bookPressure } from "@/lib/market/producerMarket/shortageGrowthRules";
import { nextPostureAnchors } from "@/lib/market/producerMarket/postureAnchorRules";
import { expectedUnitRevenue } from "@/lib/market/producerMarket/salesAdvanceRules";
import { laneKeyOf } from "@/lib/market/producerMarket/laneKey";
import * as shortageAsk from "@/lib/market/producerMarket/shortageAskRules";
import { summarizeMarket } from "./marketSolve";
import { marketInputOf, type MarketInput, type MarketResult, type MarketTurn } from "./marketTurn";
import { nextBuildingOrders, type BasketOf } from "./rules/buildWorkRules";
import { driftOf, fadedDrift, NO_DRIFT, type Drift, type PlantState } from "./rules/driftRules";
import type { HomeTurn } from "./rules/homeRules";
import { betweenMarkets, incomeTrend, nextOpening, type Till } from "./rules/moneyRules";
import { growthFromBuilds, type BuildOrderRow } from "./rules/pathRules";
import { summarizeTurn, type MarketBook } from "./rules/readingRules";
import { atRun, plannedRun } from "./rules/runPlanRules";

type Plan = MarketInput["producers"][number];
type Settled = MarketResult["producers"][number];

const MOST_PASSES = 40;
const basketOf = ((industry: string) =>
  sectorCapexBasket(industry as Parameters<typeof sectorCapexBasket>[0])) as BasketOf;

export interface PathStep {
  turn: number;
  prices: Record<string, number>;
  /** Share of what buyers asked for that arrived, by good. */
  filled: Record<string, number>;
  /** The same figures a proof reads from a fully played turn. */
  metrics: Record<string, number>;
  /** What families asked for and got, by country and then good. */
  homes: HomeTurn["homes"];
}

function homesOf(result: MarketResult): PathStep["homes"] {
  const homes: Record<string, Record<string, { asked: number; got: number }>> = {};
  for (const row of result.countryBookAttribution ?? []) {
    const asked = row.requestedBy.households ?? 0;
    if (asked > 0)
      (homes[row.countryId] ??= {})[row.commodity] = { asked, got: row.filledBy.households ?? 0 };
  }
  return homes;
}

/** Reads a solved market as if it were a played turn, so the two can be compared. */
function metricsOf({ input, plants }: MarketTurn, result: MarketResult): Record<string, number> {
  const key = (row: { countryId: string; commodity: string }) =>
    `${row.countryId}|${row.commodity}`;
  const buyers = new Map((result.countryBookAttribution ?? []).map((row) => [key(row), row]));
  const books = (result.countryBooks ?? []).map((book) => ({
    ...book,
    requestedBy: buyers.get(key(book))?.requestedBy,
    filledBy: buyers.get(key(book))?.filledBy,
  })) as unknown as MarketBook[];
  const clearingPrices: Record<string, number> = {};
  for (const row of result.prices)
    if (row.book === "world" && row.units > 0 && row.value > 0)
      clearingPrices[row.commodity] = row.value / row.units;
  const sizes = new Map(input.producers.map((plan) => [plan.id, plan.capacityUnits]));
  const settled = result.producers.map((row) => ({
    sectorType: plants[row.id]?.sectorType,
    producerSettlement: {
      capacityUnits: sizes.get(row.id),
      producedUnits: row.producedUnits,
      revenue: row.revenue,
      profit: row.profit,
      labourPaid: row.labourPaid,
    },
  }));
  return summarizeTurn(input.turn, { turn: input.turn, clearingPrices, books }, settled, [])
    .metrics;
}

/** The same plant next turn: what it kept, what it sold, what it asked, and what finished building. */
function nextPlan(
  plan: Plan,
  last: Settled,
  lanes: Record<string, number>,
  growth: number,
  drift: Drift,
  around: Parameters<typeof plannedRun>[1]
): Plan {
  const by = 1 + growth;
  const history = Object.fromEntries(
    last.products.map((row) => [`${row.commodity}|${row.book}`, row])
  );
  const each = <T>(read: (row: Settled["products"][number]) => T) =>
    Object.fromEntries(Object.entries(history).map(([key, row]) => [key, read(row)]));
  const grown: Plan = {
    ...plan,
    capacityUnits: plan.capacityUnits * by,
    outputMultiplier: plan.outputMultiplier * drift.output,
    inputs: plan.inputs.map((row) => ({
      ...row,
      unitsPerOutput: row.unitsPerOutput * drift.inputs,
    })),
    labourCost: plan.labourCost * by * drift.labour,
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
  if (plan.idleOperatingCost !== undefined) grown.idleOperatingCost = plan.idleOperatingCost * by;
  if (plan.reserveEligibleUpkeep !== undefined)
    grown.reserveEligibleUpkeep = plan.reserveEligibleUpkeep * by;
  // A store always plans to run in full, and a plant told to fill its warehouse does too.
  const before = plan.plannedRunShare ?? 0;
  const steady = plan.store || plan.runFullToStockpile || !(before > 0) || !(last.activeUnits > 0);
  const { run, glutTurns } = steady ? { run: before } : plannedRun(last as never, around);
  const next = steady ? grown : { ...atRun(grown, before, run), plannedRunShare: run };
  if (glutTurns !== undefined) next.priorGlutTurns = glutTurns;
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
  growth: (plant: string) => number,
  driftBy: (plant: string) => Drift,
  money: { between: ReadonlyMap<string, number>; grown: number },
  work: { builds: readonly BuildOrderRow[]; readAt: number }
): MarketTurn {
  const lanes: Record<string, number> = {};
  for (const row of result.prices)
    if (row.units > 0 && row.value > 0)
      lanes[laneKeyOf(row.commodity, row.book)] = row.value / row.units;
  const settled = new Map(result.producers.map((row) => [row.id, row]));
  const { input } = turn;
  // Older versions of the game have no pressure by country.
  const home =
    typeof shortageAsk.countryBookPressure === "function"
      ? shortageAsk.countryBookPressure(result.countryBooks ?? [])
      : null;
  const pressure = bookPressure(result.orderOutcomes);
  const around = {
    stages: turn.stages,
    stockCoverTurns: input.stockCoverTurns,
    resilient: input.resilientProfitability === true,
    pressureByBook: new Map(Object.entries(pressure)),
  };
  const building = nextBuildingOrders(
    input.externalOrders ?? [],
    nextOpening(input.accounts, result.accounts, money.between, money.grown),
    work.builds,
    input.turn,
    work.readAt,
    basketOf
  );
  return {
    ...turn,
    input: {
      ...input,
      turn: input.turn + 1,
      externalOrders: building.orders,
      // The saved number is what one turn needed, and the next may need more.
      maximumPlanningPasses: Math.max(MOST_PASSES, input.maximumPlanningPasses ?? 0),
      producers: input.producers.map((plan) => {
        const last = settled.get(plan.id);
        return last ? nextPlan(plan, last, lanes, growth(plan.id), driftBy(plan.id), around) : plan;
      }),
      accounts: building.accounts,
      clearingPriceByLane: lanes,
      postureAnchorByLane: nextPostureAnchors(input.postureAnchorByLane, lanes),
      ...(input.shortageAsk
        ? {
            shortageAsk: {
              ...input.shortageAsk,
              pressureByLane: pressure,
              ...(home ? { countryPressureByCountryCommodity: home } : {}),
            },
          }
        : {}),
    },
  };
}

const groupOf = ({ plants }: MarketTurn, id: string) => {
  const plant = plants[id];
  return plant ? `${plant.sectorType}|${plant.strategyId}` : "";
};
const statesOf = (turn: MarketTurn): PlantState[] =>
  turn.input.producers.map((plan) => ({
    id: plan.id,
    group: groupOf(turn, plan.id),
    run: plan.plannedRunShare ?? 1,
    capacity: plan.capacityUnits,
    outputMultiplier: plan.outputMultiplier,
    labourCost: plan.labourCost,
    inputs: Object.fromEntries(plan.inputs.map((row) => [row.commodity, row.unitsPerOutput])),
  }));

/**
 * Each turn from the saved one onwards. Turns the game went on to play are used as they
 * are, unless something was changed by hand, which the game never saw.
 */
export function followMarket(
  solve: (input: MarketInput) => MarketResult,
  saved: MarketTurn,
  turns: number,
  builds: readonly BuildOrderRow[],
  readAt: number,
  onStep: (step: PathStep) => void = () => {},
  byHand = false
): PathStep[] {
  const steps: PathStep[] = [];
  const { later = [] } = saved;
  // Companies make one-off payments between markets, and repeating those would run them dry.
  // Their cash, and the government's, is held steady, which the real game stays close to.
  const homes = new Set((saved.input.households ?? []).map((row) => row.accountId));
  const wallets = (rows: readonly Till[]) => rows.filter((row) => homes.has(row.id));
  const played = [saved, ...later].map((one) => ({
    opening: wallets(one.input.accounts),
    closing: wallets(one.outcome.accounts),
  }));
  const between = betweenMarkets(played);
  const trend = incomeTrend(played);
  const drifts = driftOf([saved, ...later].map(statesOf));
  const lastPlayed = saved.input.turn + later.length;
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
      metrics: metricsOf(now, result),
      homes: homesOf(result),
    };
    steps.push(step);
    onStep(step);
    if (i === turns) break;
    const real = byHand ? undefined : later[i];
    const { turn } = now.input;
    const at = now;
    const driftBy = (id: string) =>
      fadedDrift(drifts.get(groupOf(at, id)) ?? NO_DRIFT, turn + 1 - lastPlayed);
    const arriving = growthFromBuilds(builds, turn, turn + 1, readAt);
    // Without a list of builds, plants keep growing the way they did in the turns played.
    const growth = (id: string) =>
      builds.length > 0 ? (arriving.get(at.plants[id]?.id ?? id) ?? 0) : driftBy(id).capacity - 1;
    // Before the last played turn the trend runs backwards to what really arrived.
    const grown = trend(turn + 1 - lastPlayed);
    now = real ?? nextTurn(now, result, growth, driftBy, { between, grown }, { builds, readAt });
  }
  return steps;
}
