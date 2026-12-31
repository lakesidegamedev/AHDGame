/** Turns one settled market turn into comparable figures and accounting checks. Pure. */
import type { TurnReading } from "./types";

export interface MarketBook {
  countryId: string;
  commodity: string;
  supply: number;
  imports: number;
  exports: number;
  requested: number;
  filled: number;
  requestedBy?: Record<string, number>;
  filledBy?: Record<string, number>;
}

export interface OutcomeDoc {
  turn: number;
  clearingPrices?: Record<string, number>;
  books?: MarketBook[];
}

export interface SettledPlant {
  sectorType?: string;
  countryId?: string;
  producerSettlement?: {
    capacityUnits?: number;
    producedUnits?: number;
    revenue?: number;
    profit?: number;
    labourPaid?: number;
  };
}

/** Industries smaller than this swing on single plants, so they get no figure of their own. */
export const MINIMUM_INDUSTRY_PLANTS = 20;

const total = (values: Iterable<number>) => {
  let sum = 0;
  for (const value of values) sum += value;
  return sum;
};

interface PlantTally {
  plants: number;
  losing: number;
  idle: number;
  /** Sum of each plant's output over its capacity, each capped at 1. */
  used: number;
  revenue: number;
  profit: number;
}

const emptyTally = (): PlantTally => ({
  plants: 0,
  losing: 0,
  idle: 0,
  used: 0,
  revenue: 0,
  profit: 0,
});

function addPlant(tally: PlantTally, plant: SettledPlant) {
  const row = plant.producerSettlement ?? {};
  const profit = row.profit ?? 0;
  tally.plants++;
  tally.revenue += row.revenue ?? 0;
  tally.profit += profit;
  if (profit < 0) tally.losing++;
  if (!((row.producedUnits ?? 0) > 0)) tally.idle++;
  if ((row.capacityUnits ?? 0) > 0)
    tally.used += Math.min(1, (row.producedUnits ?? 0) / row.capacityUnits!);
}

/** Final-buyer purchases valued at the turn's clearing prices, so goods can be added up. */
function basket(books: readonly MarketBook[], prices: Record<string, number>, buyer: string) {
  let requested = 0;
  let filled = 0;
  for (const book of books) {
    const price = prices[book.commodity] ?? 0;
    requested += (book.requestedBy?.[buyer] ?? 0) * price;
    filled += (book.filledBy?.[buyer] ?? 0) * price;
  }
  return requested > 0 ? { fill: filled / requested, filled } : null;
}

export function marketResiduals(books: readonly MarketBook[]): Record<string, number> {
  const traded = new Map<string, { imports: number; exports: number }>();
  let buyers = 0;
  let oversold = 0;
  for (const book of books) {
    const trade = traded.get(book.commodity) ?? { imports: 0, exports: 0 };
    trade.imports += book.imports;
    trade.exports += book.exports;
    traded.set(book.commodity, trade);
    if (book.filledBy)
      buyers = Math.max(
        buyers,
        Math.abs(total(Object.values(book.filledBy)) - book.filled) / Math.max(1, book.filled)
      );
    const available = book.supply + book.imports - book.exports;
    oversold = Math.max(oversold, (book.filled - available) / Math.max(1, available));
  }
  let trade = 0;
  for (const { imports, exports } of traded.values())
    trade = Math.max(trade, Math.abs(imports - exports) / Math.max(1, imports, exports));
  return {
    /** Every unit imported was exported by someone. */
    importsEqualExports: trade,
    /** Deliveries by kind of buyer add up to all deliveries. */
    deliveriesAddUp: buyers,
    /** Nobody received goods that were not there. */
    nothingFromNowhere: Math.max(0, oversold),
  };
}

export function summarizeTurn(
  turn: number,
  outcome: OutcomeDoc,
  plants: readonly SettledPlant[],
  wallets: readonly { cash: number }[]
): TurnReading {
  const books = outcome.books ?? [];
  const prices = outcome.clearingPrices ?? {};
  const all = emptyTally();
  const industries = new Map<string, PlantTally>();
  for (const plant of plants) {
    addPlant(all, plant);
    const name = plant.sectorType ?? "unknown";
    const tally = industries.get(name) ?? emptyTally();
    addPlant(tally, plant);
    industries.set(name, tally);
  }
  const metrics: Record<string, number> = {};
  if (all.plants > 0) {
    metrics["level.revenue"] = all.revenue;
    metrics["level.wages"] = total(plants.map((p) => p.producerSettlement?.labourPaid ?? 0));
    metrics["share.margin"] = all.revenue > 0 ? all.profit / all.revenue : 0;
    metrics["share.losing"] = all.losing / all.plants;
    metrics["share.idle"] = all.idle / all.plants;
    metrics["share.capacityUsed"] = all.used / all.plants;
  }
  const quoted = Object.values(prices).filter((price) => price > 0);
  if (quoted.length > 0)
    metrics["level.price"] = Math.exp(total(quoted.map(Math.log)) / quoted.length);
  const households = basket(books, prices, "households");
  if (households) {
    metrics["share.householdFill"] = households.fill;
    metrics["level.householdBasket"] = households.filled;
  }
  const requested = new Map<string, { requested: number; filled: number }>();
  for (const book of books) {
    const row = requested.get(book.commodity) ?? { requested: 0, filled: 0 };
    row.requested += book.requested;
    row.filled += book.filled;
    requested.set(book.commodity, row);
  }
  for (const [commodity, row] of requested)
    if (row.requested > 0) metrics[`share.fill:${commodity}`] = row.filled / row.requested;
  for (const [commodity, price] of Object.entries(prices))
    if (price > 0) metrics[`level.price:${commodity}`] = price;
  for (const [name, tally] of industries) {
    if (tally.plants < MINIMUM_INDUSTRY_PLANTS) continue;
    metrics[`share.losing:${name}`] = tally.losing / tally.plants;
    metrics[`share.capacityUsed:${name}`] = tally.used / tally.plants;
    if (tally.revenue > 0) {
      metrics[`level.revenue:${name}`] = tally.revenue;
      metrics[`share.margin:${name}`] = tally.profit / tally.revenue;
    }
  }
  const negative = wallets.filter((wallet) => wallet.cash < -0.01).length;
  const broken =
    Object.values(metrics).filter((value) => !Number.isFinite(value)).length +
    wallets.filter((wallet) => !Number.isFinite(wallet.cash)).length;
  return {
    turn,
    metrics,
    residuals: {
      ...marketResiduals(books),
      walletsBelowZero: wallets.length > 0 ? negative / wallets.length : 0,
      brokenNumbers: broken,
    },
  };
}
