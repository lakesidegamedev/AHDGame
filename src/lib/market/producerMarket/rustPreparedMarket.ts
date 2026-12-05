import {
  HF_OMIT_RECEIPT_FILLS,
  HF_TRACK_COUNTRY_BOOKS,
  HF_TRACK_INTERNAL_DELIV,
  MARKET_OUTPUT_HEADER_BYTES,
  MARKET_OUTPUT_OFFER_WIDTH,
  MARKET_OUTPUT_ORDER_WIDTH,
  NONE,
  OF_WHOLE_UNITS,
  marketOfferUnitsSlot,
  marketOrderFlagsSlot,
  marketOrderUnitsSlot,
  marketQuantityGroup,
  marketSpendGroup,
  packRustMarket,
  rustMarketBinaryKernel,
  rustProducerMarketMode,
  unpackRustMarket,
  type PackedRustMarket,
  type RustMarketInput,
} from "./rustBridge";
import { nonNegative } from "./producerQuotes";
import type { ProducerOffer, PurchaseOrder } from "./rules";

type BinaryKernel = NonNullable<ReturnType<typeof rustMarketBinaryKernel>>;
type FullPassOptions = Pick<RustMarketInput, "omitReceiptFills" | "trackCountryBooks">;

export function canPrepareRustSettleProducerMarket(
  input: Pick<RustMarketInput, "electricityNetwork">
) {
  return rustProducerMarketMode() === "on" && rustMarketBinaryKernel(input) !== null;
}

export function prepareRustSettleProducerMarket(
  input: RustMarketInput,
  buyerOrderIds: readonly string[] = input.orders.map((order) => order.id)
): PreparedRustMarket | null {
  if (rustProducerMarketMode() !== "on") return null;
  const settle = rustMarketBinaryKernel(input);
  return settle
    ? new PreparedRustMarket(input, packRustMarket(input, true), settle, buyerOrderIds)
    : null;
}

export class PreparedRustMarket {
  private readonly wholeOrderFlags: number[] = [];
  private readonly spilloverSlots = new Map<number, number>();
  private readonly offerUnits: Float64Array;
  private readonly creditStart: number;
  private readonly outputOrderStart: number;
  private readonly outputLength: number;
  private readonly baseFlags: number;
  private wholeUnits = true;
  private planningValues: Float64Array = new Float64Array(0);
  private readonly buyerIds: Set<string>;
  private readonly buyerOrders = new Map<string, PurchaseOrder>();

  constructor(
    private readonly input: RustMarketInput,
    private readonly packed: PackedRustMarket,
    private readonly settle: BinaryKernel,
    buyerOrderIds: readonly string[]
  ) {
    this.buyerIds = new Set(buyerOrderIds);
    this.baseFlags = packed.u32s[0] & ~(HF_TRACK_COUNTRY_BOOKS | HF_OMIT_RECEIPT_FILLS);
    this.offerUnits = Float64Array.from(input.offers, (offer) => offer.units);
    this.creditStart = input.accounts.length;
    this.outputOrderStart = input.accounts.length + input.offers.length * MARKET_OUTPUT_OFFER_WIDTH;
    this.outputLength = this.outputOrderStart + input.orders.length * MARKET_OUTPUT_ORDER_WIDTH;
    for (let i = 0; i < input.orders.length; i++) {
      if (input.orders[i].wholeUnits) this.wholeOrderFlags.push(marketOrderFlagsSlot(packed, i));
    }
    packed.spilloverOrderIndices.forEach((index, i) => {
      this.spilloverSlots.set(index, packed.spilloverF64Start + i);
    });
  }

  orderIndex(id: string) {
    return this.packed.orderIdxById.get(id);
  }

  patchBuyerOrdersIfCompatible(consumerOrders: readonly PurchaseOrder[]): boolean {
    if (consumerOrders.length !== this.buyerIds.size) return false;
    const groups = new Map<string, number>();
    const seen = new Set<string>();
    for (const order of consumerOrders) {
      const index = this.orderIndex(order.id);
      if (!this.buyerIds.has(order.id) || index === undefined || seen.has(order.id)) return false;
      seen.add(order.id);
      const original = this.input.orders[index];
      if (
        original.accountId !== order.accountId ||
        original.commodity !== order.commodity ||
        original.book !== order.book ||
        original.maximumUnitPrice !== order.maximumUnitPrice ||
        original.wholeUnits !== order.wholeUnits ||
        original.priority !== order.priority ||
        original.supplierOfferId !== order.supplierOfferId ||
        original.contractUnitPrice !== order.contractUnitPrice ||
        original.countryId !== order.countryId ||
        original.stateId !== order.stateId ||
        original.demandStep !== order.demandStep ||
        original.storeRouted !== order.storeRouted ||
        original.afterMarket !== order.afterMarket ||
        original.spendGroup?.id !== order.spendGroup?.id ||
        (original.maximumSpend == null) !== (order.maximumSpend == null) ||
        original.quantityGroup?.id !== order.quantityGroup?.id ||
        original.quantityGroup?.maximumUnits !== order.quantityGroup?.maximumUnits
      )
        return false;
      if (order.spendGroup) {
        const prior = groups.get(order.spendGroup.id);
        if (prior !== undefined && prior !== order.spendGroup.maximumSpend) return false;
        groups.set(order.spendGroup.id, order.spendGroup.maximumSpend);
      }
    }
    const spendStart = this.packed.quantityGroupF64Start + this.packed.u32s[9];
    for (const order of consumerOrders) {
      const index = this.orderIndex(order.id)!;
      const slot = marketOrderUnitsSlot(this.packed, index);
      this.packed.f64s[slot] = nonNegative(order.units, "order units");
      this.packed.f64s[slot + 2] =
        order.maximumSpend == null ? 0 : nonNegative(order.maximumSpend, "order spending limit");
      if (order.spendGroup) {
        const group = marketSpendGroup(this.packed, index);
        this.packed.f64s[spendStart + group] = nonNegative(
          order.spendGroup.maximumSpend,
          "spend group limit"
        );
      }
      this.buyerOrders.set(order.id, order);
    }
    return true;
  }

  accountIndex(id: string) {
    return this.packed.acctIdxById.get(id);
  }

  setOfferUnits(index: number, units: number) {
    nonNegative(units, "offer units");
    this.offerUnits[index] = units;
    this.packed.f64s[marketOfferUnitsSlot(this.packed, index)] = Math.min(
      units,
      this.input.offers[index].deliverableUnits ?? units
    );
  }

  setOrderUnits(index: number, units: number, groupUnits?: number) {
    const { f64s, quantityGroupF64Start } = this.packed;
    f64s[marketOrderUnitsSlot(this.packed, index)] = nonNegative(units, "order units");
    if (groupUnits !== undefined) {
      const group = marketQuantityGroup(this.packed, index);
      if (group !== NONE) {
        f64s[quantityGroupF64Start + group] = nonNegative(groupUnits, "group quantity");
      }
    }
  }

  setAccountCash(index: number, cash: number) {
    this.packed.f64s[index] = nonNegative(cash, "operating cash");
  }

  setAccountCredit(index: number, credit: number) {
    this.packed.f64s[this.creditStart + index] = Math.max(
      0,
      nonNegative(credit, "intra-turn credit")
    );
  }

  setSpilloverUnits(orderIndex: number, units: number): boolean {
    const slot = this.spilloverSlots.get(orderIndex);
    if (slot === undefined) return false;
    this.packed.f64s[slot] = units;
    return true;
  }

  private setWholeUnits(enabled: boolean) {
    if (enabled === this.wholeUnits) return;
    this.wholeUnits = enabled;
    for (const slot of this.wholeOrderFlags) this.packed.u32s[slot] ^= OF_WHOLE_UNITS;
  }

  private readonly planning = {
    deliveredUnits: (index: number) =>
      this.planningValues[this.outputOrderStart + index * MARKET_OUTPUT_ORDER_WIDTH],
    cost: (index: number) =>
      this.planningValues[this.outputOrderStart + index * MARKET_OUTPUT_ORDER_WIDTH + 1],
    accountCash: (index: number) => this.planningValues[index],
  };

  /** Getters read the latest planning pass directly from the WASM output. */
  settlePlanningPass() {
    this.setWholeUnits(false);
    const { u32s, f64s } = this.packed;
    const flags = (this.baseFlags & ~HF_TRACK_INTERNAL_DELIV) | HF_OMIT_RECEIPT_FILLS;
    if (u32s[0] !== flags) u32s[0] = flags;
    const bytes = this.settle(u32s, f64s);
    this.planningValues = new Float64Array(
      bytes.buffer,
      bytes.byteOffset + MARKET_OUTPUT_HEADER_BYTES,
      this.outputLength
    );
    return this.planning;
  }

  settleCreditPass() {
    this.setWholeUnits(true);
    const { u32s, f64s } = this.packed;
    u32s[0] = this.baseFlags | HF_OMIT_RECEIPT_FILLS;
    const bytes = this.settle(u32s, f64s);
    const values = new Float64Array(
      bytes.buffer,
      bytes.byteOffset + MARKET_OUTPUT_HEADER_BYTES,
      this.creditStart
    );
    return { accountCash: (index: number) => values[index] };
  }

  settleStorePass() {
    this.setWholeUnits(true);
    const { u32s, f64s } = this.packed;
    u32s[0] = (this.baseFlags & ~HF_TRACK_INTERNAL_DELIV) | HF_OMIT_RECEIPT_FILLS;
    const bytes = this.settle(u32s, f64s);
    const values = new Float64Array(
      bytes.buffer,
      bytes.byteOffset + MARKET_OUTPUT_HEADER_BYTES,
      this.outputLength
    );
    return {
      cost: (index: number) =>
        values[this.outputOrderStart + index * MARKET_OUTPUT_ORDER_WIDTH + 1],
      accountCash: (index: number) => values[index],
    };
  }

  settleFullPass({
    trackCountryBooks = this.input.trackCountryBooks,
    omitReceiptFills = this.input.omitReceiptFills,
  }: FullPassOptions = {}) {
    this.setWholeUnits(true);
    const { u32s, f64s } = this.packed;
    u32s[0] =
      this.baseFlags |
      (trackCountryBooks === true ? HF_TRACK_COUNTRY_BOOKS : 0) |
      (omitReceiptFills ? HF_OMIT_RECEIPT_FILLS : 0);
    return unpackRustMarket(
      { ...this.input, trackCountryBooks, omitReceiptFills, ...this.snapshotRows() },
      this.packed,
      this.settle(u32s, f64s)
    );
  }

  private snapshotRows() {
    const { f64s, quantityGroupF64Start } = this.packed;
    let offers: ProducerOffer[] | undefined;
    for (let i = 0; i < this.input.offers.length; i++) {
      const offer = this.input.offers[i];
      const units = this.offerUnits[i];
      if (!Object.is(units, offer.units)) {
        (offers ??= [...this.input.offers])[i] = { ...offer, units };
      }
    }
    let orders: PurchaseOrder[] | undefined;
    const groups = new Map<string, NonNullable<PurchaseOrder["quantityGroup"]>>();
    for (let i = 0; i < this.input.orders.length; i++) {
      const original = this.input.orders[i];
      const order = this.buyerOrders.get(original.id) ?? original;
      const units = f64s[marketOrderUnitsSlot(this.packed, i)];
      const baseGroup = order.quantityGroup;
      let quantityGroup = baseGroup;
      if (baseGroup) {
        const maximumUnits = f64s[quantityGroupF64Start + marketQuantityGroup(this.packed, i)];
        if (!Object.is(maximumUnits, baseGroup.maximumUnits)) {
          quantityGroup = groups.get(baseGroup.id);
          if (!quantityGroup) {
            quantityGroup = { ...baseGroup, maximumUnits };
            groups.set(baseGroup.id, quantityGroup);
          }
        }
      }
      if (order !== original || !Object.is(units, order.units) || quantityGroup !== baseGroup) {
        (orders ??= [...this.input.orders])[i] = {
          ...order,
          units,
          ...(quantityGroup ? { quantityGroup } : {}),
        };
      }
    }
    return { offers: offers ?? this.input.offers, orders: orders ?? this.input.orders };
  }
}

type PlanningInput = {
  orderIds: readonly string[];
  unitsPerOutput: number;
  stock: number;
};

export function bindPreparedProductionMarket(
  market: PreparedRustMarket,
  input: {
    cash: ReadonlyMap<string, number>;
    credit: Readonly<Record<string, number>>;
    excludedBuyers: ReadonlySet<string>;
    plannedById: ReadonlyMap<string, number>;
    plans: readonly { id: string; accountId: string }[];
    planInputs: readonly (readonly PlanningInput[])[];
    reservedUnitsById: ReadonlyMap<string, number>;
    staticOfferCount: number;
    outputOffers: readonly { planId: string; stock: number; unitsPerOutput: number }[];
  }
) {
  const {
    cash,
    credit,
    excludedBuyers,
    plannedById,
    plans,
    planInputs,
    reservedUnitsById,
    staticOfferCount,
    outputOffers,
  } = input;
  const inputs = plans.flatMap(({ id, accountId }, i) => {
    if (excludedBuyers.has(accountId)) return [];
    return planInputs[i].map((recipe) => ({
      planId: id,
      stock: recipe.stock,
      unitsPerOutput: recipe.unitsPerOutput,
      orderIndex: market.orderIndex(recipe.orderIds[0])!,
      reservations: recipe.orderIds.slice(1).map((id) => ({
        index: market.orderIndex(id)!,
        limit: reservedUnitsById.get(id)!,
      })),
    }));
  });
  const creditAccounts = Object.keys(credit).map((id) => ({ id, index: market.accountIndex(id)! }));
  const patch = () => {
    for (let i = 0; i < outputOffers.length; i++) {
      const offer = outputOffers[i];
      market.setOfferUnits(
        staticOfferCount + i,
        offer.stock + plannedById.get(offer.planId)! * offer.unitsPerOutput
      );
    }
    for (const recipe of inputs) {
      const units = Math.max(
        0,
        plannedById.get(recipe.planId)! * recipe.unitsPerOutput - recipe.stock
      );
      market.setOrderUnits(
        recipe.orderIndex,
        units,
        recipe.reservations.length > 0 ? units : undefined
      );
      for (const { index, limit } of recipe.reservations)
        market.setOrderUnits(index, Math.min(units, limit));
    }
    for (const { id, index } of creditAccounts) market.setAccountCredit(index, credit[id] ?? 0);
  };
  return {
    settlePlanningPass: () => {
      patch();
      return market.settlePlanningPass();
    },
    settleFullPass: (options: FullPassOptions) => {
      patch();
      let index = 0;
      for (const value of cash.values()) market.setAccountCash(index++, value);
      return market.settleFullPass(options);
    },
    settleCreditPass: () => {
      patch();
      let index = 0;
      for (const value of cash.values()) market.setAccountCash(index++, value);
      return market.settleCreditPass();
    },
    settleStorePass: () => {
      patch();
      let index = 0;
      for (const value of cash.values()) market.setAccountCash(index++, value);
      return market.settleStorePass();
    },
    patchBuyerOrdersIfCompatible: (orders: readonly PurchaseOrder[]) =>
      market.patchBuyerOrdersIfCompatible(orders),
    orderIndex: (id: string) => market.orderIndex(id),
    creditAccounts,
  };
}
