import type { CommodityPriceHistory } from "@/lib/db/types/commodityPriceHistory";
import type { SectorBuildOrder } from "@/lib/db/types/corporation";
import { CAPACITY_BUILD_CANCEL_REFUND } from "@/lib/constants/capacityEconomyTables";
import { deliveredFraction, undeliveredCost } from "@/lib/corporations/buildDelivery";
import { computeBuildCost, type BuildCostInputs } from "@/lib/corporations/rules/capacityEconomy";
import { DOMESTIC_CAPEX_SERVICES, sectorCapexBomEntries } from "@/lib/corporations/rules/capexBom";
import { pacedBuildTurns, queuedUndeliveredUnitsTotal } from "@/lib/corporations/rules/capexPacing";
import { materialBuildOrderFromCost } from "@/lib/corporations/rules/materialCapex";

type Tick = Pick<CommodityPriceHistory, "commodity" | "turn" | "globalPrice" | "nationalPrices">;
type Need = { turn: number; commodity: Tick["commodity"]; units: number; price: number };
type Request = {
  turn: number;
  countryId: string;
  siteId: string;
  owner: string;
  history: readonly Tick[];
  baseTurns: number;
  plantUnits: number;
  pricing: BuildCostInputs;
  queue: readonly SectorBuildOrder[];
};
type Lot = Omit<Need, "price"> & { id: string; supplier: string; minimumPrice: number };
type Commitment = { lotId: string; supplier: string; turn: number; units: number; amount: number };
type Project = {
  owner: string;
  siteId: string;
  order: SectorBuildOrder;
  commitments: Commitment[];
  delivered: number;
  cancelled?: true;
};

/** One isolated host market. Lots are firm offers of capacity for a particular
 * turn, removed from spot supply before admission. A historic price observation,
 * yesterday's unsold units or forecast supply cannot create a lot. */
export interface ConstructionBook {
  turn: number;
  countryId: string;
  balances: ReadonlyMap<string, number>;
  lots: readonly Lot[];
  projects: ReadonlyMap<string, Project>;
}

/** Quote only. The six closed turns end at the last settled turn. */
export function quoteReservedBuild(r: Request) {
  const { pricing, turn, countryId, plantUnits } = r;
  const { sectorType, units, eraUnitScale } = pricing;
  const entries = sectorCapexBomEntries(sectorType);
  if (
    !entries?.length ||
    !Number.isSafeInteger(turn) ||
    turn < 5 ||
    ![plantUnits, units, r.baseTurns, eraUnitScale].every((n) => Number.isFinite(n) && n > 0)
  )
    throw new Error("Invalid build");
  const prices: Partial<Record<Tick["commodity"], number>> = {};
  for (const { commodity } of entries) {
    const window = new Map<number, number>();
    for (const p of r.history) {
      if (p.commodity !== commodity || p.turn <= turn - 6 || p.turn > turn) continue;
      const price = DOMESTIC_CAPEX_SERVICES.has(commodity)
        ? p.nationalPrices?.[countryId]
        : p.globalPrice;
      if (
        !Number.isInteger(p.turn) ||
        window.has(p.turn) ||
        price == null ||
        !Number.isFinite(price) ||
        price <= 0
      )
        throw new Error("Invalid price history for " + commodity);
      window.set(p.turn, price);
    }
    if (window.size !== 6) throw new Error("Missing price history for " + commodity);
    let sum = 0;
    for (let t = turn - 5; t <= turn; t++) sum += window.get(t)!;
    prices[commodity] = sum / 6;
  }
  const buildTurns = pacedBuildTurns({
    baseTurns: r.baseTurns,
    plantUnits,
    unitsOrdered: units,
    queuedUndeliveredUnits: queuedUndeliveredUnitsTotal(r.queue, turn),
  });
  // Existing sector recipes and fees. No second host-price proxy, ramp or
  // contingency charge when every input can be secured at the quoted price.
  const cost = computeBuildCost({
    ...pricing,
    strategyId: pricing.strategyId,
    liveBomShare: 1,
    liveBomPriceIndex: 1,
  });
  const detail = materialBuildOrderFromCost({
    sectorType,
    unitsOrdered: units,
    plantUnits,
    buildTurns,
    cost,
    livePrices: prices,
    eraUnitScale,
    escrowBufferRate: 0,
  });
  const needs: Need[] = [];
  for (const { commodity } of entries) {
    const quantity = detail.bomTotal[commodity]!;
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("Missing physical inputs");
    for (let i = 1; i <= buildTurns; i++)
      needs.push({
        commodity,
        price: prices[commodity]!,
        units: quantity / buildTurns,
        turn: turn + i,
      });
  }
  if (!Number.isFinite(detail.costPaidAnchor) || detail.costPaidAnchor <= 0)
    throw new Error("Invalid build price");
  return {
    turn,
    countryId,
    siteId: r.siteId,
    owner: r.owner,
    strategyId: pricing.strategyId,
    units,
    onlineTurn: turn + buildTurns,
    material: detail.quotedLiveBomCostAnchor,
    total: detail.costPaidAnchor,
    needs,
  };
}

/** Recheck the latest quote and reserve all deliveries against the same snapshot
 * as the debit. The caller must commit the returned book as a single unit. */
export function confirmReservedBuild(
  book: ConstructionBook,
  id: string,
  r: Request,
  accepted: ReturnType<typeof quoteReservedBuild>
): ConstructionBook {
  if (!id || book.countryId !== r.countryId || !r.siteId || !r.owner)
    throw new Error("Wrong construction market");
  const existing = book.projects.get(id);
  if (existing) {
    if (
      existing.owner !== r.owner ||
      existing.siteId !== r.siteId ||
      existing.order.unitsOrdered !== r.pricing.units ||
      existing.order.costPaidAnchor !== accepted.total ||
      existing.order.strategyId !== r.pricing.strategyId ||
      existing.order.onlineTurn !== accepted.onlineTurn
    )
      throw new Error("Conflicting construction request");
    return book;
  }
  const q = quoteReservedBuild(r);
  if (book.turn !== q.turn || JSON.stringify(q) !== JSON.stringify(accepted))
    throw new Error("Refresh this construction quote");
  const cash = book.balances.get(r.owner);
  if (cash == null || !Number.isFinite(cash) || cash < q.total)
    throw new Error("Insufficient funds");
  const lots = book.lots
    .map((l) => ({ ...l }))
    .sort((a, b) => a.minimumPrice - b.minimumPrice || (a.id < b.id ? -1 : 1));
  if (
    new Set(lots.map((l) => l.id)).size !== lots.length ||
    lots.some(
      (l) =>
        !l.id ||
        !l.supplier ||
        ![l.units, l.minimumPrice].every((n) => Number.isFinite(n) && n >= 0)
    )
  )
    throw new Error("Invalid supplier commitments");
  const commitments: Commitment[] = [];
  for (const need of q.needs) {
    let left = need.units;
    for (const lot of lots) {
      if (
        lot.turn !== need.turn ||
        lot.commodity !== need.commodity ||
        lot.minimumPrice > need.price ||
        lot.units === 0
      )
        continue;
      const units = Math.min(left, lot.units);
      commitments.push({
        lotId: lot.id,
        supplier: lot.supplier,
        turn: lot.turn,
        units,
        amount: units * need.price,
      });
      lot.units -= units;
      left -= units;
      if (left === 0) break;
    }
    if (left > 0) throw new Error("Unreserved " + need.commodity + " on turn " + need.turn);
  }
  const order: SectorBuildOrder = {
    reservedBuildId: id,
    unitsOrdered: q.units,
    strategyId: q.strategyId,
    costPaidAnchor: q.total,
    materialBudgetAnchor: q.material,
    startTurn: q.turn,
    onlineTurn: q.onlineTurn,
    smooth: true,
    deliveryBaseFraction: 0,
  };
  return {
    ...book,
    lots,
    balances: new Map(book.balances).set(r.owner, cash - q.total),
    projects: new Map(book.projects).set(id, {
      siteId: r.siteId,
      owner: r.owner,
      order,
      commitments,
      delivered: 0,
    }),
  };
}

/** Consume each booked delivery once. A cancellation releases future lots and
 * the ordinary undelivered refund. Paid suppliers keep prior receipts. */
export function closeReservedBuilds(
  book: ConstructionBook,
  turn: number,
  cancel?: string
): ConstructionBook {
  if (!Number.isSafeInteger(turn) || turn < book.turn || (cancel && !book.projects.has(cancel)))
    throw new Error("Invalid construction close");
  const balances = new Map(book.balances);
  const projects = new Map(book.projects);
  const lots = new Map(book.lots.map((l) => [l.id, { ...l }]));
  for (const [id, p] of projects) {
    if (p.cancelled || p.order.onlineTurn <= book.turn) continue;
    const cancelling = cancel === id && turn < p.order.onlineTurn;
    for (const c of p.commitments) {
      if (c.turn <= book.turn) continue;
      if (c.turn <= turn) balances.set(c.supplier, (balances.get(c.supplier) ?? 0) + c.amount);
      else if (cancelling) lots.get(c.lotId)!.units += c.units;
    }
    if (cancelling)
      balances.set(
        p.owner,
        (balances.get(p.owner) ?? 0) + undeliveredCost(p.order, turn) * CAPACITY_BUILD_CANCEL_REFUND
      );
    projects.set(id, {
      ...p,
      delivered: p.order.unitsOrdered * deliveredFraction(p.order, turn),
      ...(cancelling ? { cancelled: true as const } : {}),
    });
  }
  return { ...book, turn, balances, projects, lots: Array.from(lots.values()) };
}
