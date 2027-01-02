/** Hands a saved market turn to the fast model in `model/`, as plain rows of numbers. */
import { COMMODITY_SPOILAGE_PER_TURN } from "@/lib/market/inventory";
import { householdPurchaseOrders } from "@/lib/market/producerMarket/householdRules";
import { laneKeyOf } from "@/lib/market/producerMarket/laneKey";
import { nextPostureAnchors } from "@/lib/market/producerMarket/postureAnchorRules";
import { bookPressure } from "@/lib/market/producerMarket/shortageGrowthRules";
import { demandElasticity } from "@/lib/market/rules/demandCurve";
import { sectorCapexBasket } from "@/lib/corporations/rules/capexBom";
import type { MarketTurn } from "./marketTurn";
import { growthFromBuilds, type BuildOrderRow } from "./rules/pathRules";
import { nextBuildingOrders, type BasketOf } from "./rules/buildWorkRules";

const basketOf = ((industry: string) =>
  sectorCapexBasket(industry as Parameters<typeof sectorCapexBasket>[0])) as BasketOf;

const sum = <T>(rows: readonly T[], read: (row: T) => number) =>
  rows.reduce((total, row) => total + read(row), 0);

/** Share of an input a plant buys from others. What a company supplies to itself costs no cash. */
const boughtShare = (row?: { neededUnits: number; ownSiteUnits?: number }) =>
  row && row.neededUnits > 0 ? Math.max(0, 1 - (row.ownSiteUnits ?? 0) / row.neededUnits) : 1;

/** A plant that is cut orders less of everything, so what arrived is set against the run it made. */
const supplied = (
  row: { neededUnits: number; arrivedUnits: number; ownSiteUnits?: number } | undefined,
  made: number
) => ({
  bought: boughtShare(row),
  got:
    row && row.neededUnits > 0 && made > 0
      ? Math.min(1, row.arrivedUnits / row.neededUnits / Math.min(1, made))
      : 1,
});

/** What the model starts from: the turn as it ended, and what is already known to be coming. */
export function modelInputOf(
  saved: MarketTurn,
  turns: number,
  work: { builds: readonly BuildOrderRow[]; readAt: number }
) {
  const { input, outcome, plants } = saved;
  const lanes: string[] = [];
  const laneAt = new Map<string, number>();
  const lane = (key: string) => {
    let at = laneAt.get(key);
    if (at === undefined) {
      at = lanes.length;
      lanes.push(key);
      laneAt.set(key, at);
    }
    return at;
  };
  const settled = new Map(outcome.producers.map((row) => [row.id, row]));
  const growth = Array.from({ length: turns }, (_, i) =>
    growthFromBuilds(work.builds, input.turn + i, input.turn + i + 1, work.readAt)
  );
  const homes = new Set((input.households ?? []).map((row) => row.accountId));
  const owners = new Set(input.producers.map((row) => row.accountId));
  const builder = (account: string) => account.includes('"investmentBuyer"');
  const asked = new Map<
    number,
    { home: number; plants: number; builders: number; other: number }
  >();
  const laneFor = (commodity: string, book: string) => lane(laneKeyOf(commodity, book));
  const got = new Map<number, number>();
  for (const row of outcome.orderOutcomes) {
    const at = laneFor(row.commodity, row.book);
    const units = Math.max(0, row.requestedUnits - (row.spilloverRequestedUnits ?? 0));
    const total = asked.get(at) ?? { home: 0, plants: 0, builders: 0, other: 0 };
    if (homes.has(row.accountId)) total.home += units;
    else if (owners.has(row.accountId)) total.plants += units;
    else if (builder(row.accountId)) total.builders += units;
    else total.other += units;
    asked.set(at, total);
    got.set(at, (got.get(at) ?? 0) + row.deliveredUnits);
  }
  const companies: string[] = [];
  const companyAt = new Map<string, number>();
  const company = (id: string) => {
    let at = companyAt.get(id);
    if (at === undefined) {
      at = companies.push(id) - 1;
      companyAt.set(id, at);
    }
    return at;
  };
  const traded = new Map<number, { units: number; value: number }>();
  const rows = input.producers.flatMap((plan) => {
    const last = settled.get(plan.id);
    if (!last) return [];
    const country = plants[plan.id]?.countryId ?? saved.countries?.[plan.id] ?? "";
    // A run cut by short inputs reports its plan after some of the cut. Wages are billed for
    // the share of the whole plan that was made, so that share gives the plan back. A plant that
    // ran can also report no plan at all.
    const planned = last.billedRunShare
      ? last.producedUnits / last.billedRunShare
      : Math.max(last.plannedUnits ?? 0, last.producedUnits);
    const outputs = plan.outputs.map((output) => {
      const key = laneKeyOf(output.commodity, output.book);
      const at = lane(key);
      const sale = last.products.find(
        (row) => row.commodity === output.commodity && row.book === output.book
      );
      const total = traded.get(at) ?? { units: 0, value: 0 };
      total.units += sale?.soldUnits ?? 0;
      total.value += sale?.revenue ?? 0;
      traded.set(at, total);
      const pressure =
        output.book === "world"
          ? input.shortageAsk?.countryPressureByCountryCommodity?.[`${country}|${output.commodity}`]
          : undefined;
      return {
        lane: at,
        per_output: output.unitsPerOutput,
        reference: output.referenceUnitPrice,
        automatic: output.policy.kind === "automatic",
        markup:
          output.policy.kind === "automatic"
            ? output.policy.targetMarkup
            : output.policy.kind === "costPlus"
              ? output.policy.markup
              : 0,
        cost_plus: output.policy.kind === "costPlus",
        ask: sale?.askingUnitPrice ?? 0,
        offered: sale?.offeredUnits ?? 0,
        sold: sale?.deliveredUnits ?? 0,
        stock: sum(
          last.outputStock.filter(
            (row) => row.commodity === output.commodity && row.book === output.book
          ),
          (row) => row.units
        ),
        lower: sale?.askBracket?.lowerAsk ?? 0,
        rejected: sale?.askBracket?.rejectedAsk ?? 0,
        bracket_reference: sale?.askBracket?.referenceUnitPrice ?? 0,
        bracket_turns: sale?.askBracket?.turns ?? 0,
        home_pressure: pressure ?? 0,
        outside: sale && sale.deliveredUnits > 0 ? sale.soldUnits / sale.deliveredUnits : 1,
        glutted:
          input.shortageAsk?.localOversuppliedByStateCommodity?.[
            `${plan.stateId}|${output.commodity}`
          ] ?? false,
      };
    });
    return [
      {
        sector: plants[plan.id]?.sectorType ?? "",
        country,
        company: company(plan.accountId),
        active: last.activeUnits,
        planned,
        run: last.plannedRunShare ?? 0,
        steady: Boolean(plan.store || plan.runFullToStockpile),
        glut_turns: last.priorGlutTurns ?? 0,
        produced: last.producedUnits,
        offered: last.offeredUnits,
        sold: last.deliveredUnits,
        // What a plant hands to its own company counts as sold when it plans its next run.
        revenue:
          last.revenue +
          sum(
            last.products,
            (row) =>
              (row.internalDeliveredUnits ?? 0) * (row.captiveUnitValue || row.askingUnitPrice || 0)
          ),
        inputs_used: last.inputsConsumed,
        labour: last.labourPaid + last.labourArrears,
        site: last.otherOperatingPaid + last.otherOperatingArrears,
        idle: last.idleOperatingCost ?? 0,
        other_sales: Math.max(0, last.revenue - sum(last.products, (row) => row.revenue)),
        cut: (last.runCutBy?.length ?? 0) > 0,
        inputs: plan.inputs.map((row) => ({
          lane: lane(laneKeyOf(row.commodity, row.book)),
          per_output: row.unitsPerOutput,
          highest: row.maximumUnitPrice,
          ...supplied(
            last.inputReceipts?.find((one) => one.commodity === row.commodity),
            last.producedUnits / (planned || 1)
          ),
        })),
        outputs,
        growth: growth.map((by) => by.get(plants[plan.id]?.id ?? plan.id) ?? 0),
      },
    ];
  });
  // How much building work each coming turn holds, by lane, next to this one.
  const building: number[][] = [];
  let orders = input.externalOrders ?? [];
  for (let i = 0; i < turns; i++) {
    orders = nextBuildingOrders(
      orders,
      [],
      work.builds,
      input.turn + i,
      work.readAt,
      basketOf
    ).orders;
    const units = new Array<number>(lanes.length).fill(0);
    for (const row of orders)
      if (builder(row.accountId)) units[laneFor(row.commodity, row.book)] += row.units;
    building.push(units);
  }
  const first = new Array<number>(lanes.length).fill(0);
  for (const row of input.externalOrders ?? [])
    if (builder(row.accountId)) first[laneFor(row.commodity, row.book)] += row.units;
  const clearing: Record<string, number> = { ...input.clearingPriceByLane };
  for (const [at, { units, value }] of traded) if (units > 0) clearing[lanes[at]] = value / units;
  const pressures = bookPressure(outcome.orderOutcomes);
  const anchors = nextPostureAnchors(input.postureAnchorByLane, clearing);
  // What buyers other than plants would pay, as steps of price and units.
  const bids = new Map<number, Map<number, number>>();
  const bid = (at: number, price: number, units: number) => {
    const steps = bids.get(at) ?? new Map<number, number>();
    steps.set(price, (steps.get(price) ?? 0) + units);
    bids.set(at, steps);
  };
  const cash = new Map(input.accounts.map((row) => [row.id, row.cash]));
  for (const home of input.households ?? [])
    for (const row of householdPurchaseOrders({ ...home, cash: cash.get(home.accountId) ?? 0 }))
      bid(laneFor(row.commodity, row.book), row.maximumUnitPrice, row.units);
  for (const row of [...(input.externalOrders ?? []), ...(input.residualOrders ?? [])])
    bid(
      laneFor(row.commodity, row.book),
      row.maximumUnitPrice,
      Math.min(row.units, (row.maximumSpend ?? Infinity) / row.maximumUnitPrice)
    );
  return {
    turn: input.turn,
    turns,
    cover: input.stockCoverTurns ?? 0,
    sensitivity: input.demandCurve?.priceSensitivity ?? 7,
    most_step: input.shortageAsk?.maxStep ?? 0.06,
    most_multiple: input.shortageAsk?.maxMultiplier ?? 3,
    passes_on_costs: input.resilientProfitability === true,
    pace: saved.stages?.runPaceDrop ?? 0.25,
    lanes: lanes.map((key, at) => {
      const commodity = key.split("|")[0];
      const one = asked.get(at) ?? { home: 0, plants: 0, builders: 0, other: 0 };
      return {
        good: commodity,
        book: key.slice(commodity.length + 1),
        clearing: clearing[key] ?? 0,
        anchor: anchors[key] ?? 0,
        pressure: pressures[key] ?? 1,
        ...one,
        delivered: got.get(at) ?? 0,
        spoils:
          COMMODITY_SPOILAGE_PER_TURN[commodity as keyof typeof COMMODITY_SPOILAGE_PER_TURN] ?? 0,
        elasticity: demandElasticity(commodity).price,
        bids: [...(bids.get(at) ?? [])].sort(([a], [b]) => a - b),
        building: building.map((row) => (first[at] > 0 ? (row[at] ?? 0) / first[at] : 1)),
      };
    }),
    plants: rows,
    companies,
  };
}
