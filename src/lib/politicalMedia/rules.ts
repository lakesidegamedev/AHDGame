/**
 * Political advertising (funded media orders). Orders use only advertising
 * units left after commercial buyers clear, and each unit is sold at its quoted
 * anchor value. See allocatePoliticalAdOrders.
 */

export interface PoliticalAdOrderDemand {
  orderId: string;
  countryId: string;
  stateId: string;
  createdTurn: number;
  budgetAnchor: number;
  /**
   * Presidential Media Spending can buy nationally. Character ads stay in their target state.
   */
  countryWide?: boolean;
  /** The effect already landed, so unfilled spend goes to the fallback fund, not the buyer. */
  noRefund?: boolean;
}

export interface PoliticalAdSellerOffer {
  sectorId: string;
  corporationId: string;
  countryId: string;
  stateId: string;
  /** Total available output units after any commercial sales. */
  unsoldUnits: number;
  /** Units offered before commercial sales, for the final sold fraction. */
  offeredUnits: number;
  /** Price of one unit after the ordinary book's posture and price factors. */
  unitPriceAnchor: number;
  /** Captured at quote time and used to calculate the seller's native cash receipt. */
  sellerLocalPerAnchor: number;
}

export interface PoliticalAdSellerAllocation {
  orderId: string;
  sectorId: string;
  corporationId: string;
  units: number;
  amountAnchor: number;
  sellerLocalAmount: number;
  sellerLocalPerAnchor: number;
  soldFractionAfterAllocation: number;
}

export interface PoliticalAdOrderAllocation {
  orderId: string;
  requestedAnchor: number;
  deliveredAnchor: number;
  /** Funded fallback spend when no advertising outlet operates in the target state. */
  fallbackAnchor: number;
  unfilledAnchor: number;
  deliveredUnits: number;
  sellers: PoliticalAdSellerAllocation[];
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Spend one quarter of a funded order for a weaker local effect when no outlet exists. */
const POLITICAL_MEDIA_NO_OUTLET_FALLBACK_SHARE = 0.25;

/**
 * Smallest allocation worth a seller receipt, one hundredth of an anchor.
 * Residual arithmetic leaves floating point dust (around 1e-14 units). A
 * receipt that small does not change a seller's cash balance, so the money
 * move refuses the whole settlement and the order's escrow is stranded.
 * Anything below this is treated as no airtime at all.
 */
export const POLITICAL_MEDIA_MIN_ALLOCATION_ANCHOR = 0.01;

export function politicalMediaStateKey(countryId: string, stateId: string): string {
  return `${countryId}:${stateId}`;
}

/** Fraction of the frozen requested anchor budget that actually cleared. */
export function politicalMediaFillRatio(deliveredAnchor: number, requestedAnchor: number): number {
  if (
    !Number.isFinite(deliveredAnchor) ||
    !Number.isFinite(requestedAnchor) ||
    deliveredAnchor <= 0 ||
    requestedAnchor <= 0
  )
    return 0;
  return Math.max(0, Math.min(1, deliveredAnchor / requestedAnchor));
}

interface OrderBalance {
  order: PoliticalAdOrderDemand;
  requestedAnchor: number;
  remainingAnchor: number;
  deliveredAnchor: number;
  deliveredUnits: number;
  allocations: PoliticalAdSellerAllocation[];
}

interface SellerBalance {
  seller: PoliticalAdSellerOffer;
  remainingUnits: number;
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const id = key(item);
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return groups;
}

function sumRequests(orders: readonly OrderBalance[]): number {
  return orders.reduce(
    (sum, order) =>
      order.remainingAnchor >= POLITICAL_MEDIA_MIN_ALLOCATION_ANCHOR
        ? sum + order.remainingAnchor
        : sum,
    0
  );
}

// Each local group is capped by its own state's supply. Remove capped groups
// from the shared ratio so the rest of the country can still use spare airtime.
function sharedFillRatio(
  totalSupply: number,
  nationalDemand: number,
  local: readonly { supply: number; demand: number }[]
): number {
  let supply = totalSupply;
  let demand = nationalDemand + local.reduce((sum, row) => sum + row.demand, 0);
  const caps = [...local].sort((a, b) => a.supply / a.demand - b.supply / b.demand);
  for (const cap of caps) {
    if (cap.supply / cap.demand >= Math.min(1, supply / demand)) break;
    supply -= cap.supply;
    demand -= cap.demand;
  }
  return demand > 0 ? Math.min(1, Math.max(0, supply / demand)) : 1;
}

function payForAirtime(orders: readonly OrderBalance[], sellers: SellerBalance[], ratio: number) {
  let sellerIndex = 0;
  for (const order of orders) {
    let quota = order.remainingAnchor * ratio;
    while (quota >= POLITICAL_MEDIA_MIN_ALLOCATION_ANCHOR && sellerIndex < sellers.length) {
      const lot = sellers[sellerIndex]!;
      const { seller, remainingUnits } = lot;
      const price = seller.unitPriceAnchor;
      const supplyAnchor = remainingUnits * price;
      const amountAnchor = Math.min(supplyAnchor, quota);
      const units = supplyAnchor <= quota ? remainingUnits : amountAnchor / price;
      if (!(units > 0) || amountAnchor < POLITICAL_MEDIA_MIN_ALLOCATION_ANCHOR) {
        sellerIndex++;
        continue;
      }
      lot.remainingUnits = Math.max(0, remainingUnits - units);
      order.allocations.push({
        orderId: order.order.orderId,
        sectorId: seller.sectorId,
        corporationId: seller.corporationId,
        units,
        amountAnchor,
        sellerLocalAmount: amountAnchor * seller.sellerLocalPerAnchor,
        sellerLocalPerAnchor: seller.sellerLocalPerAnchor,
        soldFractionAfterAllocation:
          Number.isFinite(seller.offeredUnits) && seller.offeredUnits > 0
            ? Math.min(1, (seller.offeredUnits - lot.remainingUnits) / seller.offeredUnits)
            : 0,
      });
      order.deliveredAnchor += amountAnchor;
      order.deliveredUnits += units;
      order.remainingAnchor = Math.max(0, order.remainingAnchor - amountAnchor);
      quota = Math.max(0, quota - amountAnchor);
      if (lot.remainingUnits * price < POLITICAL_MEDIA_MIN_ALLOCATION_ANCHOR) sellerIndex++;
    }
  }
}

/** Clear political orders against inventory left by business ads. At a given
 * price, eligible buyers get the same fraction of their remaining requests,
 * subject to state supply limits. Character ads never cross state borders.
 */
export function allocatePoliticalAdOrders(
  orders: readonly PoliticalAdOrderDemand[],
  sellers: readonly PoliticalAdSellerOffer[],
  statesWithOutlets: ReadonlySet<string> = new Set(),
  fallbackEligibleStates: ReadonlySet<string> = new Set(),
  fallbackCountries: ReadonlySet<string> = new Set()
): PoliticalAdOrderAllocation[] {
  const states: OrderBalance[] = [...orders]
    .sort((a, b) => a.createdTurn - b.createdTurn || compareText(a.orderId, b.orderId))
    .map((order) => {
      const requestedAnchor = Number.isFinite(order.budgetAnchor)
        ? Math.max(0, order.budgetAnchor)
        : 0;
      return {
        order,
        requestedAnchor,
        remainingAnchor: requestedAnchor,
        deliveredAnchor: 0,
        deliveredUnits: 0,
        allocations: [],
      };
    });
  const offers = sellers.filter(
    (seller) =>
      Number.isFinite(seller.unitPriceAnchor) &&
      seller.unitPriceAnchor > 0 &&
      Number.isFinite(seller.sellerLocalPerAnchor) &&
      seller.sellerLocalPerAnchor > 0 &&
      Number.isFinite(seller.unsoldUnits * seller.unitPriceAnchor) &&
      seller.unsoldUnits * seller.unitPriceAnchor >= POLITICAL_MEDIA_MIN_ALLOCATION_ANCHOR
  );
  const offersByCountry = groupBy(offers, (seller) => seller.countryId);

  for (const [country, countryOrders] of groupBy(states, (entry) => entry.order.countryId)) {
    const nationalOrders = countryOrders.filter((entry) => entry.order.countryWide);
    const localOrders = groupBy(
      countryOrders.filter((entry) => !entry.order.countryWide),
      (entry) => entry.order.stateId
    );
    const tiers = groupBy(offersByCountry.get(country) ?? [], (offer) => offer.unitPriceAnchor);
    for (const [price, offersAtPrice] of [...tiers].sort(([a], [b]) => a - b)) {
      const nationalDemand = sumRequests(nationalOrders);
      const lots = offersAtPrice
        .sort(
          (a, b) =>
            compareText(a.corporationId, b.corporationId) || compareText(a.sectorId, b.sectorId)
        )
        .map((seller) => ({ seller, remainingUnits: seller.unsoldUnits }));
      const totalSupply = lots.reduce((sum, lot) => sum + lot.remainingUnits * price, 0);
      const local = [...groupBy(lots, (lot) => lot.seller.stateId)].flatMap(
        ([stateId, stateLots]) => {
          const entries = localOrders.get(stateId) ?? [];
          const demand = sumRequests(entries);
          if (demand < POLITICAL_MEDIA_MIN_ALLOCATION_ANCHOR) return [];
          return [
            {
              entries,
              stateLots,
              demand,
              supply: stateLots.reduce((sum, lot) => sum + lot.remainingUnits * price, 0),
            },
          ];
        }
      );
      const ratio = sharedFillRatio(totalSupply, nationalDemand, local);
      // Reserve the state-only quotas before placing nationwide orders.
      // The shared ratio already determines how much each order receives.
      for (const group of local) {
        payForAirtime(group.entries, group.stateLots, Math.min(ratio, group.supply / group.demand));
      }
      payForAirtime(nationalOrders, lots, ratio);
    }
  }

  return states.map((entry) => {
    const { order } = entry;
    let fallbackAnchor = 0;
    if (
      entry.allocations.length === 0 &&
      !statesWithOutlets.has(politicalMediaStateKey(order.countryId, order.stateId)) &&
      fallbackEligibleStates.has(politicalMediaStateKey(order.countryId, order.stateId))
    ) {
      fallbackAnchor = entry.remainingAnchor * POLITICAL_MEDIA_NO_OUTLET_FALLBACK_SHARE;
      entry.deliveredAnchor += fallbackAnchor;
      entry.remainingAnchor = Math.max(0, entry.remainingAnchor - fallbackAnchor);
    }
    if (order.noRefund && fallbackCountries.has(order.countryId)) {
      fallbackAnchor += entry.remainingAnchor;
      entry.deliveredAnchor += entry.remainingAnchor;
      entry.remainingAnchor = 0;
    }

    return {
      orderId: order.orderId,
      requestedAnchor: entry.requestedAnchor,
      deliveredAnchor: entry.deliveredAnchor,
      fallbackAnchor,
      unfilledAnchor: entry.remainingAnchor,
      deliveredUnits: entry.deliveredUnits,
      sellers: entry.allocations,
    };
  });
}
