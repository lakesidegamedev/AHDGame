/**
 * Group members first redirects finite market output after existing agreements.
 * Buyers reserve the full public benchmark; consumed-input discounts settle separately. Residual buyers share only unreserved inputs.
 * The normal revenue and input-cost rails account for these goods exactly once.
 */
import { allocateGroupSupply, groupSupplyLane, type SupplyMember } from "./supply";
import { clampGroupDiscount } from "./discounts";
import { canReceiveGroupSupply } from "./participation";
export interface CoordinationBuyer {
  sectorId: string;
  memberId: string;
  countryId: string;
  stateId: string;
  requiredUnits: number;
  contractedUnits: number;
  publicPriceFactor?: number;
}
export interface CoordinationSeller {
  sectorId: string;
  memberId: string;
  countryId: string;
  stateId: string;
  units: number;
  committedUnits: number;
  /** Measured physical output ceiling, not a revenue nameplate. */
  physicalUnits: number;
}
export interface GroupMarketReceipt {
  supplierId: string;
  supplierSectorId: string;
  buyerId: string;
  buyerSectorId: string;
  commodity: string;
  units: number;
  amountAnchor: number;
  /** Gross benchmark is accounted once; rebate settles on actual consumption. */
  discount?: number;
  /** Anchor freight added to the goods value for a cross-region delivery. */
  freightAnchor?: number;
  /** Same freight, per delivered unit, for the sector input-cost rail. */
  freightPerUnitAnchor?: number;
  /** State-line crossings the lane was charged for; 0 is a co-located delivery. */
  freightHops?: number;
}
export interface CoordinationBook {
  commodity: string;
  turn: number;
  supply: number;
  demand: number;
  unitPriceAnchor: number;
  /** With freight settlement, only co-located deliveries bypass the public network. */
  members: readonly SupplyMember[];
  /**
   * Public freight rate for the world and commodity. Absent means no delivery
   * crosses a state line: only co-located lanes are legal, as before.
   */
  freight?: CoordinationFreight;
  sellers: readonly CoordinationSeller[];
  buyers: readonly CoordinationBuyer[];
}
export interface CoordinationFreight {
  /** Public freight rate for one unit over one state-line crossing, per-turn anchor money. */
  perUnitPerHopAnchor: number;
  /** Crossings between the two states; `null` when no haul exists between them. */
  laneHops: (seller: CoordinationSeller, buyer: CoordinationBuyer) => number | null;
  /** Trade-policy gate for a foreign leg. Absent blocks every cross-country lane. */
  tradeOpen?: (seller: CoordinationSeller, buyer: CoordinationBuyer) => boolean;
}
export interface GroupLaneQuote {
  hops: number;
  freightPerUnitAnchor: number;
}
const finitePositive = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);
/**
 * Price one group delivery lane. A co-located delivery is free of freight; every
 * other lane pays the public rate for the crossings it makes, so a group
 * preference never becomes a cheaper transport network than the open market.
 * Fails closed: no route, no rate, or no open trade route means no lane.
 */
export function groupSupplyLaneQuote(
  seller: Pick<CoordinationSeller, "countryId" | "stateId">,
  buyer: Pick<CoordinationBuyer, "countryId" | "stateId">,
  freight?: CoordinationFreight
): GroupLaneQuote | null {
  if (!seller.countryId || !buyer.countryId || !seller.stateId || !buyer.stateId) return null;
  if (seller.countryId === buyer.countryId && seller.stateId === buyer.stateId)
    return { hops: 0, freightPerUnitAnchor: 0 };
  if (!freight) return null;
  const perUnitPerHopAnchor = finitePositive(freight.perUnitPerHopAnchor);
  if (!(perUnitPerHopAnchor > 0)) return null;
  const foreign = seller.countryId !== buyer.countryId;
  if (
    foreign &&
    freight.tradeOpen?.(seller as CoordinationSeller, buyer as CoordinationBuyer) !== true
  )
    return null;
  const hops = freight.laneHops(seller as CoordinationSeller, buyer as CoordinationBuyer);
  if (hops == null || !Number.isFinite(hops) || hops <= 0) return null;
  return { hops, freightPerUnitAnchor: perUnitPerHopAnchor * hops };
}
export function coordinateGroupBook(input: CoordinationBook) {
  const receipts: GroupMarketReceipt[] = [];
  const reservedBySeller = new Map<string, number>();
  const availabilityByBuyer = new Map<string, number>();
  const spendByBuyer = new Map<string, number>();
  const empty = () => ({ receipts, reservedBySeller, availabilityByBuyer, spendByBuyer });
  if (!(input.unitPriceAnchor > 0) || !Number.isFinite(input.unitPriceAnchor)) return empty();
  const committedSupply = input.sellers.reduce(
    (sum, s) => sum + finitePositive(s.committedUnits),
    0
  );
  const contractedDemand = input.buyers.reduce(
    (sum, b) => sum + Math.min(finitePositive(b.requiredUnits), finitePositive(b.contractedUnits)),
    0
  );
  const supply = Math.max(0, finitePositive(input.supply) - committedSupply);
  const totalDemand = input.buyers.reduce((sum, b) => sum + finitePositive(b.requiredUnits), 0);
  const demand = Math.max(
    0,
    Math.max(finitePositive(input.demand), totalDemand) -
      Math.max(committedSupply, contractedDemand)
  );
  if (!(supply > 0 && demand > 0)) return empty();
  // Sector ids let the allocator enforce location while cash remains a CORPORATION budget.
  // Split each corporation's cash across all of its input sectors before allocation.
  const costByCorp = new Map<string, number>();
  for (const b of input.buyers)
    costByCorp.set(
      b.memberId,
      (costByCorp.get(b.memberId) ?? 0) +
        finitePositive(b.requiredUnits - b.contractedUnits) * input.unitPriceAnchor
    );
  const members = new Map(input.members.map((m) => [m.id, m]));
  const sellerBySector = new Map(input.sellers.map((s) => [s.sectorId, s]));
  const buyerBySector = new Map(input.buyers.map((b) => [b.sectorId, b]));
  const sectorMemberIds = new Set<string>();
  const sectorMembers: SupplyMember[] = [];
  for (const row of [...input.sellers, ...input.buyers]) {
    const member = members.get(row.memberId);
    if (!member || sectorMemberIds.has(row.sectorId)) continue;
    sectorMemberIds.add(row.sectorId);
    const need = buyerBySector.get(row.sectorId);
    const cost = need
      ? finitePositive(need.requiredUnits - need.contractedUnits) * input.unitPriceAnchor
      : 0;
    const total = costByCorp.get(member.id) ?? 0;
    sectorMembers.push({
      ...member,
      id: row.sectorId,
      cashAvailableAnchor:
        total > 0 ? (finitePositive(member.cashAvailableAnchor) * cost) / total : 0,
    });
  }
  const lanes = new Set<string>();
  const laneQuoteByPair = new Map<string, GroupLaneQuote>();
  const pairKey = (supplierSectorId: string, buyerSectorId: string) =>
    supplierSectorId + "\u0000" + buyerSectorId;
  const eligibleSellers = input.sellers.filter((s) => {
    const m = members.get(s.memberId);
    return m?.operator === "npp" && !m.vacant && !m.stateOwned;
  });
  const eligibleBuyers = input.buyers.filter((b) => {
    const m = members.get(b.memberId);
    return m && canReceiveGroupSupply(m, m.preference, "members", input.turn);
  });
  for (const s of eligibleSellers)
    for (const b of eligibleBuyers) {
      if (members.get(s.memberId)!.rootId !== members.get(b.memberId)!.rootId) continue;
      if (s.memberId === b.memberId) continue;
      // Never turn a group preference into a trade-policy or transport bypass:
      // only a co-located delivery skips the network, the rest pay its rate.
      const quote = groupSupplyLaneQuote(s, b, input.freight);
      if (!quote) continue;
      lanes.add(groupSupplyLane(s.sectorId, b.sectorId, input.commodity));
      laneQuoteByPair.set(pairKey(s.sectorId, b.sectorId), quote);
    }
  const offers = eligibleSellers.map((s) => ({
    memberId: s.sectorId,
    scope: input.commodity,
    producedUnits: Math.min(finitePositive(s.units), finitePositive(s.physicalUnits)),
    committedUnits: Math.max(0, s.committedUnits),
  }));
  const available = offers.reduce(
    (sum, s) => sum + finitePositive(s.producedUnits - s.committedUnits),
    0
  );
  const ceiling = Math.min(supply, demand);
  const scale = available > 0 ? Math.min(1, ceiling / available) : 0;
  for (const o of offers)
    o.producedUnits = o.committedUnits + finitePositive(o.producedUnits - o.committedUnits) * scale;
  const reservations = allocateGroupSupply({
    turn: input.turn,
    policy: "members",
    members: sectorMembers,
    offers,
    needs: input.buyers.map((b) => ({
      memberId: b.sectorId,
      scope: input.commodity,
      requiredUnits: b.requiredUnits,
      contractedUnits: b.contractedUnits,
    })),
    marketPriceByScope: new Map([[input.commodity, input.unitPriceAnchor]]),
    legalLanes: lanes,
  });
  for (const r of reservations) {
    const seller = sellerBySector.get(r.supplierId)!;
    const buyer = buyerBySector.get(r.buyerId)!;
    const quote = laneQuoteByPair.get(pairKey(r.supplierId, r.buyerId));
    const freightPerUnitAnchor = quote?.freightPerUnitAnchor ?? 0;
    const freightAnchor = r.units * freightPerUnitAnchor;
    receipts.push({
      supplierId: seller.memberId,
      supplierSectorId: seller.sectorId,
      buyerId: buyer.memberId,
      buyerSectorId: buyer.sectorId,
      commodity: input.commodity,
      units: r.units,
      amountAnchor: r.amountAnchor,
      discount: clampGroupDiscount(members.get(seller.memberId)?.supplyDiscount),
      ...(freightPerUnitAnchor > 0
        ? { freightPerUnitAnchor, freightAnchor, freightHops: quote!.hops }
        : {}),
    });
    reservedBySeller.set(seller.sectorId, (reservedBySeller.get(seller.sectorId) ?? 0) + r.units);
    spendByBuyer.set(
      buyer.memberId,
      (spendByBuyer.get(buyer.memberId) ?? 0) + r.amountAnchor + freightAnchor
    );
  }
  const reserved = receipts.reduce((sum, r) => sum + r.units, 0);
  if (!(reserved > 0)) return empty();
  const residualAvailability =
    demand > reserved ? Math.min(1, Math.max(0, supply - reserved) / (demand - reserved)) : 1;
  const receivedBySector = new Map<string, number>();
  for (const r of receipts)
    receivedBySector.set(r.buyerSectorId, (receivedBySector.get(r.buyerSectorId) ?? 0) + r.units);
  for (const buyer of input.buyers) {
    const received = receivedBySector.get(buyer.sectorId) ?? 0;
    const contracted = Math.min(
      finitePositive(buyer.requiredUnits),
      finitePositive(buyer.contractedUnits)
    );
    const needed = finitePositive(buyer.requiredUnits);
    if (needed > 0)
      availabilityByBuyer.set(
        buyer.sectorId,
        Math.min(
          1,
          (contracted +
            received +
            Math.max(0, needed - received - contracted) * residualAvailability) /
            needed
        )
      );
  }
  return empty();
}

/** Partition physical delivery by verified local supply, so priority cannot create a shipping lane. */
export function coordinationSlices(
  input: CoordinationBook,
  localAvailability?: ReadonlyMap<string, ReadonlyMap<string, number>>,
  localDemand?: ReadonlyMap<string, ReadonlyMap<string, { demand: number }>>
): CoordinationBook[] {
  const states = [...new Set(input.buyers.map((b) => b.stateId))].sort();
  const slices = states.flatMap((state) => {
    const availability = localAvailability?.get(state)?.get(input.commodity);
    const demand = localDemand?.get(state)?.get(input.commodity)?.demand;
    if (
      !state ||
      availability == null ||
      demand == null ||
      !Number.isFinite(availability) ||
      !Number.isFinite(demand) ||
      demand <= 0
    )
      return [];
    return [
      {
        ...input,
        supply: Math.max(
          0,
          Math.min(input.supply, demand * Math.min(1, Math.max(0, availability)))
        ),
        demand,
        sellers: input.sellers.filter((s) => s.stateId === state),
        buyers: input.buyers.filter((b) => b.stateId === state),
      },
    ];
  });
  // Local delivered pools can overlap a reachable country book. Share its finite
  // ceiling proportionally instead of giving the first state the whole budget.
  const delivered = slices.reduce((sum, slice) => sum + finitePositive(slice.supply), 0);
  const scale = delivered > 0 ? Math.min(1, finitePositive(input.supply) / delivered) : 0;
  return slices.map((slice) => ({ ...slice, supply: slice.supply * scale }));
}
export function coordinateGroupMarket(
  input: CoordinationBook,
  localAvailability?: ReadonlyMap<string, ReadonlyMap<string, number>>,
  localDemand?: ReadonlyMap<string, ReadonlyMap<string, { demand: number }>>
) {
  const receipts: GroupMarketReceipt[] = [],
    reservedBySeller = new Map<string, number>(),
    availabilityByBuyer = new Map<string, number>(),
    spendByBuyer = new Map<string, number>();
  const cash = new Map(input.members.map((m) => [m.id, m.cashAvailableAnchor]));
  let supplyLeft = finitePositive(input.supply);
  for (const slice of coordinationSlices(input, localAvailability, localDemand)) {
    const result = coordinateGroupBook({
      ...slice,
      supply: Math.min(slice.supply, supplyLeft),
      members: input.members.map((m) => ({ ...m, cashAvailableAnchor: cash.get(m.id) ?? 0 })),
    });
    receipts.push(...result.receipts);
    supplyLeft = Math.max(0, supplyLeft - result.receipts.reduce((n, r) => n + r.units, 0));
    for (const [id, units] of result.reservedBySeller)
      reservedBySeller.set(id, (reservedBySeller.get(id) ?? 0) + units);
    for (const [id, amount] of result.spendByBuyer) {
      spendByBuyer.set(id, (spendByBuyer.get(id) ?? 0) + amount);
      cash.set(id, Math.max(0, (cash.get(id) ?? 0) - amount));
    }
    for (const [id, availability] of result.availabilityByBuyer)
      availabilityByBuyer.set(id, availability);
  }
  return { receipts, reservedBySeller, availabilityByBuyer, spendByBuyer };
}
