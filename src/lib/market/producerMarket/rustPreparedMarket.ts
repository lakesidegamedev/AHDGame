import {
  HF_OMIT_RECEIPT_FILLS,
  HF_SKIP_PRICES,
  HF_TRACK_COUNTRY_BOOKS,
  HF_TRACK_INTERNAL_DELIV,
  HF_TRACK_TRADE_FLOWS,
  NONE,
  OF_WHOLE_UNITS,
  marketOfferUnitsSlot,
  marketOrderAccountIndex,
  marketOrderFlagsSlot,
  marketOrderUnitsSlot,
  marketQuantityGroup,
  marketSpendGroup,
  packRustMarket,
  rustMarketBinaryKernel,
  rustPreparedMarketKernel,
  rustProducerMarketMode,
  unpackRustMarket,
  type PackedRustMarket,
  type PreparedBinMarketBinding,
  type RustMarketInput,
} from "./rustBridge";
import { compareId, nonNegative, rustBinaryFillViews } from "./producerQuotes";
import { fundedBuyerKind } from "./fundedBuyerDemandRules";
import { seedProducerTradeFlowSummary } from "./tradeFlowSummary";
import {
  fundedPairFlowKey,
  seedFundedSupplySettlementSummary,
  type FundedDeliveryAgreement,
} from "@/lib/turn/corporation/rules/contractFundedDeliveries";
import type { ProducerMarketResult, ProducerOffer, PurchaseOrder } from "./rules";
import { rustBinaryReceiptOrderIndices } from "./wideEconomyRules";

type FullPassOptions = Pick<RustMarketInput, "omitReceiptFills" | "trackCountryBooks"> & {
  skipPrices?: boolean;
};

type CompactPreview = Pick<ProducerMarketResult, "accounts"> & {
  offers: Pick<ProducerMarketResult["offers"][number], "id" | "offeredUnits" | "deliveredUnits">[];
  orders: Pick<ProducerMarketResult["orders"][number], "id" | "deliveredUnits" | "cost">[];
  seededFills?: Map<string, { units: number; cost: number }>;
};

type CompactBinding = PreparedBinMarketBinding & {
  settle_compact_preview?(seededFills: boolean): Float64Array;
  read_compact_preview?(): Float64Array;
};
type PreparedKernel = new (u32s: Uint32Array, f64s: Float64Array) => CompactBinding;

function compactIndices(rows: readonly { id: string }[], sorted: boolean): number[] {
  const indices = Array.from({ length: rows.length }, (_, i) => i);
  return sorted ? indices : indices.sort((a, b) => compareId(rows[a].id, rows[b].id));
}

export function canPrepareRustSettleProducerMarket(
  input: Pick<RustMarketInput, "electricityNetwork">
) {
  return (
    rustProducerMarketMode() === "on" &&
    rustMarketBinaryKernel(input) !== null &&
    rustPreparedMarketKernel(input) !== null
  );
}

export function prepareRustSettleProducerMarket(
  input: RustMarketInput,
  buyerOrderIds: readonly string[] = input.orders.map((order) => order.id),
  templateOrderIds: readonly string[] = [],
  spilloverHouseholdIds?: ReadonlySet<string>,
  contractPairs?: readonly FundedDeliveryAgreement[]
): PreparedRustMarket | null {
  if (rustProducerMarketMode() !== "on") return null;
  const Kernel = rustPreparedMarketKernel(input);
  return Kernel
    ? new PreparedRustMarket(
        input,
        packRustMarket(input, true, spilloverHouseholdIds),
        Kernel as PreparedKernel,
        buyerOrderIds,
        templateOrderIds,
        contractPairs
      )
    : null;
}

// A slot can only be appended once per pass. The native patch methods
// consume these views synchronously, in order of first change.
class ChangedSlots {
  private readonly marked: Uint8Array;
  private readonly indices: Uint32Array;
  private count = 0;

  constructor(count: number) {
    this.marked = new Uint8Array(count);
    this.indices = new Uint32Array(count);
  }

  add(index: number) {
    const marked = this.marked[index];
    if (marked) return;
    if (marked === undefined) throw new RangeError("Invalid prepared market slot");
    this.marked[index] = 1;
    this.indices[this.count++] = index;
  }

  get size() {
    return this.count;
  }

  get slots() {
    return this.indices.subarray(0, this.count);
  }

  clear() {
    if (this.count * 4 < this.marked.length) {
      for (let i = 0; i < this.count; i++) this.marked[this.indices[i]] = 0;
    } else {
      this.marked.fill(0);
    }
    this.count = 0;
  }
}

export class PreparedRustMarket {
  private compactOrder?: { accounts: number[]; offers: number[]; orders: number[] };
  private readonly wholeOrderFlags: number[] = [];
  private readonly spilloverSlots = new Map<number, number>();
  private readonly offerUnits: Float64Array;
  private readonly creditStart: number;
  private readonly baseFlags: number;
  private readonly wasmMarket: CompactBinding;
  private disposed = false;
  // Patch flags last one pass. Snapshot flags last for the entire receipt.
  private readonly dirtyOffers: ChangedSlots;
  private readonly dirtyOrders: ChangedSlots;
  private readonly dirtyQtyGroups: ChangedSlots;
  private readonly dirtySpendGroups: ChangedSlots;
  private readonly dirtyCredit: ChangedSlots;
  private valScratch = new Float64Array(0);
  private val2Scratch = new Float64Array(0);
  private cashDirty = false;
  private spilloverDirty = false;
  private wholeUnits = true;
  private lastCompactOutput: false | "store" | "storeWithSeededFills" = false;
  private planningValues: Float64Array = new Float64Array(0);
  private readonly buyerIds: Set<string>;
  private readonly buyerOrders = new Map<string, PurchaseOrder>();
  private readonly snapshotOfferIndices: ChangedSlots;
  private readonly snapshotOrderIndices: ChangedSlots;
  private readonly snapshotQtyGroups: ChangedSlots;
  private readonly ordersByQtyGroup = new Map<number, number[]>();
  private tradeFlowKindsSet = false;
  private pendingSplitOptions?: FullPassOptions;
  private readonly orderKindIds: Uint32Array;
  private readonly kindLabels: string[] = [];
  private readonly wideBookIds: Uint32Array;
  private readonly accountIds: string[];
  private readonly templateIds: Set<string>;
  private readonly templateIndices: number[];
  private readonly activeOrderMask: Uint8Array;
  private decodedOrders?: {
    results: ProducerMarketResult["orders"];
    buyers: ProducerMarketResult["tradeReceipt"]["orders"];
    source: readonly PurchaseOrder[];
    slotsById?: readonly number[];
    bySlot: (ProducerMarketResult["orders"][number] | undefined)[];
  };

  private spilloverUnitsByOrder: ReadonlyMap<string, number> | undefined;

  constructor(
    private readonly input: RustMarketInput,
    private readonly packed: PackedRustMarket,
    Kernel: PreparedKernel,
    buyerOrderIds: readonly string[],
    templateOrderIds: readonly string[] = [],
    private readonly contractPairs?: readonly FundedDeliveryAgreement[]
  ) {
    this.wasmMarket = new Kernel(packed.u32s, packed.f64s);
    this.spilloverUnitsByOrder = input.spilloverUnitsByOrder;
    this.buyerIds = new Set(buyerOrderIds);
    for (let i = 0; i < templateOrderIds.length; i++) this.buyerIds.add(templateOrderIds[i]);
    this.templateIds = new Set(templateOrderIds);
    const templateIndices = new Array<number>(templateOrderIds.length);
    for (let i = 0; i < templateOrderIds.length; i++) {
      templateIndices[i] = packed.orderIdxById.get(templateOrderIds[i])!;
    }
    this.templateIndices = templateIndices;
    this.dirtySpendGroups = new ChangedSlots(packed.u32s[10]);
    this.dirtyCredit = new ChangedSlots(input.accounts.length);
    this.dirtyOffers = new ChangedSlots(input.offers.length);
    this.snapshotOfferIndices = new ChangedSlots(input.offers.length);
    this.dirtyQtyGroups = new ChangedSlots(packed.u32s[9]);
    this.snapshotQtyGroups = new ChangedSlots(packed.u32s[9]);
    this.dirtyOrders = new ChangedSlots(input.orders.length);
    this.snapshotOrderIndices = new ChangedSlots(input.orders.length);
    this.activeOrderMask = new Uint8Array(input.orders.length).fill(1);
    for (let i = 0; i < this.templateIndices.length; i++) {
      this.activeOrderMask[this.templateIndices[i]] = 0;
    }
    this.baseFlags = packed.u32s[0] & ~(HF_TRACK_COUNTRY_BOOKS | HF_OMIT_RECEIPT_FILLS);
    const offerUnits = new Float64Array(input.offers.length);
    for (let i = 0; i < input.offers.length; i++) offerUnits[i] = input.offers[i].units;
    this.offerUnits = offerUnits;
    const accountIds = new Array<string>(input.accounts.length);
    for (let i = 0; i < input.accounts.length; i++) accountIds[i] = input.accounts[i].id;
    this.accountIds = accountIds;
    if (contractPairs?.length) {
      const accounts = packed.acctIdxById;
      const commodities = new Map<string, number>();
      for (let i = 0; i < packed.commList.length; i++) commodities.set(packed.commList[i], i);
      const states = new Map<string, number>();
      for (let i = 0; i < packed.stateList.length; i++) states.set(packed.stateList[i], i);
      const rows: number[] = [];
      const stateStride = packed.stateList.length + 1;
      const canPackCommState = packed.commList.length * stateStride <= Number.MAX_SAFE_INTEGER;
      const seenPacked = canPackCommState ? new Map<number, Map<number, Set<number>>>() : null;
      const seenNested = canPackCommState
        ? null
        : new Map<number, Map<number, Map<number, Set<number>>>>();
      const markPair = (buyer: number, seller: number, comm: number, state: number): boolean => {
        if (seenPacked) {
          let bySeller = seenPacked.get(buyer);
          if (!bySeller) seenPacked.set(buyer, (bySeller = new Map()));
          let commStates = bySeller.get(seller);
          if (!commStates) bySeller.set(seller, (commStates = new Set()));
          const packedKey = comm * stateStride + (state === NONE ? 0 : state + 1);
          if (commStates.has(packedKey)) return false;
          commStates.add(packedKey);
          return true;
        }
        let bySeller = seenNested!.get(buyer);
        if (!bySeller) seenNested!.set(buyer, (bySeller = new Map()));
        let byComm = bySeller.get(seller);
        if (!byComm) bySeller.set(seller, (byComm = new Map()));
        let stateSet = byComm.get(comm);
        if (!stateSet) byComm.set(comm, (stateSet = new Set()));
        if (stateSet.has(state)) return false;
        stateSet.add(state);
        return true;
      };
      for (const pair of contractPairs) {
        const buyer = accounts.get(pair.buyerCorpId);
        const seller = accounts.get(pair.supplierCorpId);
        const comm = commodities.get(pair.commodity);
        if (buyer === undefined || seller === undefined || buyer === seller || comm === undefined) {
          continue;
        }
        const pairState = pair.stateId ? states.get(pair.stateId) : undefined;
        if (markPair(buyer, seller, comm, NONE)) {
          rows.push(buyer, seller, comm, NONE);
        }
        if (pairState !== undefined && markPair(buyer, seller, comm, pairState)) {
          rows.push(buyer, seller, comm, pairState);
        }
      }
      (
        this.wasmMarket as PreparedBinMarketBinding & {
          set_contract_pairs(pairs: Uint32Array): void;
        }
      ).set_contract_pairs(Uint32Array.from(rows));
    }
    const kinds = new Map<string, number>();
    // Orders share buyers. Classify each packed account on its first order so
    // the trade summary keeps its first-seen label order.
    // Bound the dense buffer to 64 bytes per order when many accounts are idle.
    const kindByAccount =
      input.accounts.length > 16 * input.orders.length
        ? new Map<number, number>()
        : new Uint32Array(input.accounts.length).fill(NONE);
    this.orderKindIds = new Uint32Array(input.orders.length);
    const wideBookList: number[] = [];
    for (let i = 0; i < packed.bookList.length; i++) {
      if (packed.bookList[i].startsWith("wide:")) wideBookList.push(i);
    }
    this.wideBookIds = Uint32Array.from(wideBookList);
    this.creditStart = input.accounts.length;
    for (let i = 0; i < input.orders.length; i++) {
      const account = marketOrderAccountIndex(packed, i);
      let kind =
        kindByAccount instanceof Map
          ? (kindByAccount.get(account) ?? NONE)
          : kindByAccount[account];
      if (kind === NONE) {
        const label = fundedBuyerKind(input.orders[i].accountId) ?? "companies";
        let id = kinds.get(label);
        if (id === undefined) {
          id = this.kindLabels.length;
          this.kindLabels.push(label);
          kinds.set(label, id);
        }
        kind = id;
        if (kindByAccount instanceof Map) kindByAccount.set(account, kind);
        else kindByAccount[account] = kind;
      }
      this.orderKindIds[i] = kind;
      if (input.orders[i].wholeUnits) this.wholeOrderFlags.push(marketOrderFlagsSlot(packed, i));
      const group = marketQuantityGroup(packed, i);
      if (group !== NONE) {
        const indices = this.ordersByQtyGroup.get(group) ?? [];
        indices.push(i);
        this.ordersByQtyGroup.set(group, indices);
      }
    }
    packed.spilloverOrderIndices.forEach((index, i) => {
      this.spilloverSlots.set(index, packed.spilloverF64Start + i);
    });
  }

  dispose() {
    this.decodedOrders = undefined;
    if (this.disposed) return;
    this.disposed = true;
    this.wasmMarket.free();
  }

  private flushPatches() {
    if (this.disposed) throw new Error("Prepared market has been disposed");
    const { packed } = this;
    const { f64s } = packed;
    if (this.dirtyOffers.size > 0) {
      const idxs = this.dirtyOffers.slots;
      const { values } = this.patchScratch(idxs.length);
      for (let i = 0; i < idxs.length; i++) values[i] = f64s[marketOfferUnitsSlot(packed, idxs[i])];
      this.wasmMarket.patch_offers(idxs, values);
      this.dirtyOffers.clear();
    }
    if (this.dirtyOrders.size > 0) {
      const idxs = this.dirtyOrders.slots;
      const { values, values2 } = this.patchScratch(idxs.length);
      for (let i = 0; i < idxs.length; i++) {
        const slot = marketOrderUnitsSlot(packed, idxs[i]);
        values[i] = f64s[slot];
        values2[i] = f64s[slot + 2];
      }
      this.wasmMarket.patch_orders(idxs, values, values2);
      this.dirtyOrders.clear();
    }
    if (this.dirtyQtyGroups.size > 0) {
      const idxs = this.dirtyQtyGroups.slots;
      const { values } = this.patchScratch(idxs.length);
      const qtyStart = packed.quantityGroupF64Start;
      for (let i = 0; i < idxs.length; i++) values[i] = f64s[qtyStart + idxs[i]];
      this.wasmMarket.patch_qty_groups(idxs, values);
      this.dirtyQtyGroups.clear();
    }
    if (this.dirtySpendGroups.size > 0) {
      const idxs = this.dirtySpendGroups.slots;
      const { values } = this.patchScratch(idxs.length);
      const spendStart = packed.quantityGroupF64Start + packed.u32s[9];
      for (let i = 0; i < idxs.length; i++) values[i] = f64s[spendStart + idxs[i]];
      this.wasmMarket.patch_spend_groups(idxs, values);
      this.dirtySpendGroups.clear();
    }
    if (this.dirtyCredit.size > 0) {
      const idxs = this.dirtyCredit.slots;
      const { values } = this.patchScratch(idxs.length);
      const creditStart = this.creditStart;
      for (let i = 0; i < idxs.length; i++) values[i] = f64s[creditStart + idxs[i]];
      this.wasmMarket.patch_credit(idxs, values);
      this.dirtyCredit.clear();
    }
    if (this.cashDirty) {
      this.wasmMarket.patch_cash(f64s.subarray(0, this.creditStart));
      this.cashDirty = false;
    }
    if (this.spilloverDirty) {
      this.wasmMarket.patch_spillover(
        f64s.subarray(
          packed.spilloverF64Start,
          packed.spilloverF64Start + packed.spilloverOrderIndices.length
        )
      );
      this.spilloverDirty = false;
    }
  }

  private patchScratch(length: number) {
    if (this.valScratch.length < length) {
      const capacity = Math.max(length, this.valScratch.length * 2, 1);
      this.valScratch = new Float64Array(capacity);
      this.val2Scratch = new Float64Array(capacity);
    }
    return {
      values: this.valScratch.subarray(0, length),
      values2: this.val2Scratch.subarray(0, length),
    };
  }

  orderIndex(id: string) {
    return this.packed.orderIdxById.get(id);
  }

  /** Only the matching full pass can use these slots. Rebuilds can reorder buyers. */
  orderLookupsFor(result: ProducerMarketResult) {
    const rows = this.decodedOrders;
    if (!rows || rows.results !== result.orders || rows.buyers !== result.tradeReceipt.orders)
      return undefined;
    const index = this.packed.orderIdxById;
    const { source, bySlot } = rows;
    // The receipt keeps clearing order without inactive templates. Published
    // results use ID order. Keep both traversals separate from the solver slots.
    const receiptResults =
      bySlot.length === rows.buyers.length ? bySlot : bySlot.filter((row) => row !== undefined);
    let sortedBuyers = rows.buyers;
    if (rows.slotsById) {
      const active: PurchaseOrder[] = [];
      for (const slot of rows.slotsById) if (bySlot[slot]) active.push(source[slot]);
      sortedBuyers = active;
    } else if (!this.packed.ordersSortedById) {
      sortedBuyers = rows.buyers.slice().sort((a, b) => compareId(a.id, b.id));
    }
    return {
      bySlot,
      buyersBySlot: source,
      orderResults: {
        get(id: string, receiptIndex?: number) {
          const result = receiptIndex === undefined ? undefined : receiptResults[receiptIndex];
          if (result?.id === id) return result;
          const slot = index.get(id);
          return slot === undefined ? undefined : bySlot[slot];
        },
      },
      buyerById: {
        get(id: string, resultIndex?: number) {
          const buyer = resultIndex === undefined ? undefined : sortedBuyers[resultIndex];
          if (buyer?.id === id) return buyer;
          const slot = index.get(id);
          return slot === undefined || !bySlot[slot] ? undefined : source[slot];
        },
      },
    };
  }

  patchBuyerOrdersIfCompatible(consumerOrders: readonly PurchaseOrder[], partial = false): boolean {
    this.lastCompactOutput = false;
    if (!partial && consumerOrders.length > this.buyerIds.size) return false;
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
      const units = nonNegative(order.units, "order units");
      const spend =
        order.maximumSpend == null ? 0 : nonNegative(order.maximumSpend, "order spending limit");
      if (this.packed.f64s[slot] !== units || this.packed.f64s[slot + 2] !== spend) {
        this.packed.f64s[slot] = units;
        this.packed.f64s[slot + 2] = spend;
        this.dirtyOrders.add(index);
      }
      if (order.spendGroup) {
        const group = marketSpendGroup(this.packed, index);
        const maximumSpend = nonNegative(order.spendGroup.maximumSpend, "spend group limit");
        if (this.packed.f64s[spendStart + group] !== maximumSpend) {
          this.packed.f64s[spendStart + group] = maximumSpend;
          this.dirtySpendGroups.add(group);
        }
      }
      this.buyerOrders.set(order.id, order);
      this.activeOrderMask[index] = 1;
      this.snapshotOrderIndices.add(index);
    }
    if (!partial)
      for (const id of this.buyerIds) {
        if (seen.has(id)) continue;
        const index = this.orderIndex(id)!;
        const slot = marketOrderUnitsSlot(this.packed, index);
        if (this.packed.f64s[slot] !== 0 || this.packed.f64s[slot + 2] !== 0) {
          this.packed.f64s[slot] = 0;
          this.packed.f64s[slot + 2] = 0;
          this.dirtyOrders.add(index);
        }
        this.buyerOrders.delete(id);
        if (this.templateIds.has(id)) this.activeOrderMask[index] = 0;
        this.snapshotOrderIndices.add(index);
      }
    return true;
  }

  patchDirtyBuyerOrdersIfCompatible(orders: readonly PurchaseOrder[]): boolean {
    return this.patchBuyerOrdersIfCompatible(orders, true);
  }

  patchResidualOrdersOnly(orders: readonly PurchaseOrder[]): boolean {
    for (const order of orders) if (!this.templateIds.has(order.id)) return false;
    return this.patchDirtyBuyerOrdersIfCompatible(orders);
  }

  accountIndex(id: string) {
    return this.packed.acctIdxById.get(id);
  }

  setOfferUnits(index: number, units: number) {
    nonNegative(units, "offer units");
    if (Object.is(this.offerUnits[index], units)) return;
    this.offerUnits[index] = units;
    this.lastCompactOutput = false;
    this.snapshotOfferIndices.add(index);
    const slot = marketOfferUnitsSlot(this.packed, index);
    const packedUnits = Math.min(units, this.input.offers[index].deliverableUnits ?? units);
    if (this.packed.f64s[slot] !== packedUnits) {
      this.packed.f64s[slot] = packedUnits;
      this.dirtyOffers.add(index);
    }
  }

  setOrderUnits(index: number, units: number, groupUnits?: number) {
    const { f64s, quantityGroupF64Start } = this.packed;
    const slot = marketOrderUnitsSlot(this.packed, index);
    const packedUnits = nonNegative(units, "order units");
    if (f64s[slot] !== packedUnits) {
      this.lastCompactOutput = false;
      f64s[slot] = packedUnits;
      this.dirtyOrders.add(index);
      this.snapshotOrderIndices.add(index);
    }
    if (groupUnits !== undefined) {
      const group = marketQuantityGroup(this.packed, index);
      if (group !== NONE) {
        const packedGroupUnits = nonNegative(groupUnits, "group quantity");
        if (f64s[quantityGroupF64Start + group] !== packedGroupUnits) {
          this.lastCompactOutput = false;
          f64s[quantityGroupF64Start + group] = packedGroupUnits;
          this.dirtyQtyGroups.add(group);
          this.snapshotQtyGroups.add(group);
        }
      }
    }
  }

  setAccountCash(index: number, cash: number) {
    const value = nonNegative(cash, "operating cash");
    if (this.packed.f64s[index] !== value) {
      this.lastCompactOutput = false;
      this.packed.f64s[index] = value;
      this.cashDirty = true;
    }
  }

  setAccountCredit(index: number, credit: number) {
    const value = Math.max(0, nonNegative(credit, "intra-turn credit"));
    if (this.packed.f64s[this.creditStart + index] !== value) {
      this.lastCompactOutput = false;
      this.packed.f64s[this.creditStart + index] = value;
      this.dirtyCredit.add(index);
    }
  }

  setSpilloverUnits(orderIndex: number, units: number): boolean {
    const slot = this.spilloverSlots.get(orderIndex);
    if (slot === undefined) return false;
    this.packed.f64s[slot] = units;
    this.lastCompactOutput = false;
    this.spilloverDirty = true;
    return true;
  }

  patchSpilloverUnits(units: ReadonlyMap<string, number>) {
    if (this.spilloverUnitsByOrder === units) return;
    this.spilloverUnitsByOrder = units;
    for (const [orderIndex, slot] of this.spilloverSlots) {
      const id = this.input.orders[orderIndex].id;
      const value = units.get(id) ?? 0;
      if (this.packed.f64s[slot] !== value) {
        this.lastCompactOutput = false;
        this.packed.f64s[slot] = value;
        this.spilloverDirty = true;
      }
    }
  }

  private setWholeUnits(enabled: boolean) {
    if (enabled === this.wholeUnits) return;
    this.wholeUnits = enabled;
    for (const slot of this.wholeOrderFlags) this.packed.u32s[slot] ^= OF_WHOLE_UNITS;
  }

  private readonly planning = {
    // Exclude the cash prefix and cost suffix. A missing slot must
    // never return a balance or a cost as a delivered quantity.
    deliveredBySlot: (): Readonly<Float64Array> =>
      this.planningValues.subarray(this.creditStart, this.creditStart + this.input.orders.length),
    costsBySlot: (): Readonly<Float64Array> =>
      this.planningValues.subarray(
        this.creditStart + this.input.orders.length,
        this.creditStart + this.input.orders.length * 2
      ),
    deliveredUnits: (index: number) => this.planningValues[this.creditStart + index],
    cost: (index: number) =>
      this.planningValues[this.creditStart + this.input.orders.length + index],
    accountCash: (index: number) => this.planningValues[index],
  };

  /** Getters read the latest planning pass directly from the WASM output. */
  settlePlanningPass() {
    this.lastCompactOutput = false;
    this.setWholeUnits(false);
    const flags =
      (this.baseFlags & ~HF_TRACK_INTERNAL_DELIV) | HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES;
    this.flushPatches();
    this.wasmMarket.set_flags(flags, false);
    this.planningValues = this.wasmMarket.settle_planning();
    return this.planning;
  }

  settleCreditPass(includeSeededFills?: boolean) {
    this.lastCompactOutput = false;
    this.setWholeUnits(true);
    const flags =
      (this.baseFlags & ~HF_TRACK_INTERNAL_DELIV) | HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES;
    this.flushPatches();
    this.wasmMarket.set_flags(flags, true);
    const values =
      includeSeededFills === undefined
        ? this.wasmMarket.settle_credit()
        : (this.wasmMarket.settle_compact_credit?.(includeSeededFills) ??
          this.wasmMarket.settle_store(includeSeededFills));
    if (includeSeededFills !== undefined)
      this.lastCompactOutput = includeSeededFills ? "storeWithSeededFills" : "store";
    return { accountCash: (index: number) => values[index] };
  }

  settlePlanningCreditPass() {
    this.lastCompactOutput = false;
    this.setWholeUnits(false);
    const flags =
      (this.baseFlags & ~HF_TRACK_INTERNAL_DELIV) | HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES;
    this.flushPatches();
    this.wasmMarket.set_flags(flags, false);
    const values = this.wasmMarket.settle_credit();
    return { accountCash: (index: number) => values[index] };
  }

  readPlanningOutputs() {
    this.planningValues = (
      this.wasmMarket as PreparedBinMarketBinding & { read_planning_outputs(): Float64Array }
    ).read_planning_outputs();
    return this.planning;
  }

  settleStorePass(recordCompactFallback = false) {
    this.lastCompactOutput = false;
    this.setWholeUnits(true);
    const flags =
      (this.baseFlags & ~HF_TRACK_INTERNAL_DELIV) | HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES;
    this.flushPatches();
    this.wasmMarket.set_flags(flags, true);
    const values = this.wasmMarket.settle_store(recordCompactFallback);
    this.lastCompactOutput = recordCompactFallback ? "storeWithSeededFills" : "store";
    return {
      cost: (index: number) => values[this.creditStart + index],
      accountCash: (index: number) => values[index],
    };
  }

  get supportsAfterMarketSplit(): boolean {
    return (
      typeof this.wasmMarket.settle_until_after_market === "function" &&
      typeof this.wasmMarket.patch_after_market_orders === "function" &&
      typeof this.wasmMarket.finish_after_market === "function"
    );
  }

  settleUntilAfterMarket({
    trackCountryBooks = this.input.trackCountryBooks,
    omitReceiptFills = this.input.omitReceiptFills,
    skipPrices = false,
  }: FullPassOptions = {}) {
    if (!this.supportsAfterMarketSplit) {
      throw new Error("Prepared market addon does not support after-market split");
    }
    this.lastCompactOutput = false;
    this.setWholeUnits(true);
    const flags =
      this.baseFlags |
      (trackCountryBooks === true ? HF_TRACK_COUNTRY_BOOKS : 0) |
      (omitReceiptFills ? HF_OMIT_RECEIPT_FILLS : 0) |
      (skipPrices ? HF_SKIP_PRICES : 0) |
      (!omitReceiptFills ? HF_TRACK_TRADE_FLOWS : 0);
    this.flushPatches();
    if (!omitReceiptFills && !this.tradeFlowKindsSet) {
      this.wasmMarket.set_trade_flow_kinds(this.orderKindIds, Math.max(1, this.kindLabels.length));
      this.tradeFlowKindsSet = true;
    }
    const delivered = this.wasmMarket.settle_until_after_market!(flags);
    this.pendingSplitOptions = { trackCountryBooks, omitReceiptFills, skipPrices };
    const offers = new Array<CompactPreview["offers"][number]>(this.input.offers.length);
    for (let i = 0; i < this.input.offers.length; i++) {
      offers[i] = {
        id: this.input.offers[i].id,
        offeredUnits: this.packed.f64s[marketOfferUnitsSlot(this.packed, i)],
        deliveredUnits: delivered[i],
      };
    }
    return { offers };
  }

  patchAfterMarketOrders(orders: readonly PurchaseOrder[]): boolean {
    if (!this.supportsAfterMarketSplit || !this.pendingSplitOptions) return false;
    const seen = new Set<string>();
    const indices: number[] = [];
    for (const order of orders) {
      const index = this.orderIndex(order.id);
      if (
        !this.templateIds.has(order.id) ||
        index === undefined ||
        seen.has(order.id) ||
        order.afterMarket !== true ||
        order.spendGroup != null
      )
        return false;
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
        (original.maximumSpend == null) !== (order.maximumSpend == null) ||
        original.quantityGroup?.id !== order.quantityGroup?.id ||
        original.quantityGroup?.maximumUnits !== order.quantityGroup?.maximumUnits
      )
        return false;
      indices.push(index);
    }
    const idxs = new Uint32Array(indices.length);
    const { values, values2 } = this.patchScratch(indices.length);
    for (let i = 0; i < indices.length; i++) {
      const order = orders[i];
      const index = indices[i];
      const slot = marketOrderUnitsSlot(this.packed, index);
      const units = nonNegative(order.units, "order units");
      const spend =
        order.maximumSpend == null ? 0 : nonNegative(order.maximumSpend, "order spending limit");
      this.packed.f64s[slot] = units;
      this.packed.f64s[slot + 2] = spend;
      idxs[i] = index;
      values[i] = units;
      values2[i] = spend;
      this.buyerOrders.set(order.id, order);
      this.activeOrderMask[index] = 1;
      this.snapshotOrderIndices.add(index);
    }
    this.wasmMarket.patch_after_market_orders!(idxs, values, values2);
    return true;
  }

  finishAfterMarket() {
    const options = this.pendingSplitOptions;
    if (!options || !this.supportsAfterMarketSplit) {
      throw new Error("No pending split market settlement");
    }
    this.pendingSplitOptions = undefined;
    const bytes = this.wasmMarket.finish_after_market!();
    return this.decodeFullPass(bytes, options);
  }

  settleFullPass({
    trackCountryBooks = this.input.trackCountryBooks,
    omitReceiptFills = this.input.omitReceiptFills,
    skipPrices = false,
  }: FullPassOptions = {}) {
    this.lastCompactOutput = false;
    this.setWholeUnits(true);
    const flags =
      this.baseFlags |
      (trackCountryBooks === true ? HF_TRACK_COUNTRY_BOOKS : 0) |
      (omitReceiptFills ? HF_OMIT_RECEIPT_FILLS : 0) |
      (skipPrices ? HF_SKIP_PRICES : 0) |
      (!omitReceiptFills ? HF_TRACK_TRADE_FLOWS : 0);
    this.flushPatches();
    if (!omitReceiptFills && !this.tradeFlowKindsSet) {
      this.wasmMarket.set_trade_flow_kinds(this.orderKindIds, Math.max(1, this.kindLabels.length));
      this.tradeFlowKindsSet = true;
    }
    const bytes = this.wasmMarket.settle_full(flags);
    return this.decodeFullPass(bytes, { trackCountryBooks, omitReceiptFills, skipPrices });
  }

  settleCompactPreviewPass(includeSeededFills = true): CompactPreview {
    if (!this.wasmMarket.settle_compact_preview) {
      const result = this.settleFullPass({
        trackCountryBooks: false,
        omitReceiptFills: true,
        skipPrices: true,
      });
      return includeSeededFills ? { ...result, seededFills: this.wideSeededFills() } : result;
    }
    this.lastCompactOutput = false;
    this.setWholeUnits(true);
    this.flushPatches();
    const result = this.decodeCompactPreview(
      this.wasmMarket.settle_compact_preview(includeSeededFills)
    );
    if (includeSeededFills) result.seededFills = this.wideSeededFills();
    return result;
  }

  readLastCompactPreviewPass(): CompactPreview {
    if (!this.lastCompactOutput) throw new Error("No current compact store pass to read");
    const result = this.wasmMarket.read_compact_preview
      ? this.decodeCompactPreview(this.wasmMarket.read_compact_preview())
      : this.readLastFullPass();
    return this.lastCompactOutput === "storeWithSeededFills"
      ? { ...result, seededFills: this.wideSeededFills() }
      : result;
  }

  private decodeCompactPreview(values: Float64Array): CompactPreview {
    const { accounts, offers, orders } = this.input;
    const indices = (this.compactOrder ??= {
      accounts: compactIndices(accounts, this.packed.accountsSortedById),
      offers: compactIndices(offers, this.packed.offersSortedById),
      orders: compactIndices(orders, this.packed.ordersSortedById),
    });
    const orderStart = accounts.length + offers.length;
    const costStart = orderStart + orders.length;
    const orderRows: CompactPreview["orders"] = [];
    for (const i of indices.orders) {
      if (this.activeOrderMask[i])
        orderRows.push({
          id: orders[i].id,
          deliveredUnits: values[orderStart + i],
          cost: values[costStart + i],
        });
    }
    const accountRows = new Array<CompactPreview["accounts"][number]>(indices.accounts.length);
    for (let ai = 0; ai < indices.accounts.length; ai++) {
      const i = indices.accounts[ai];
      accountRows[ai] = { id: accounts[i].id, cash: values[i] };
    }
    const offerRows = new Array<CompactPreview["offers"][number]>(indices.offers.length);
    for (let oi = 0; oi < indices.offers.length; oi++) {
      const i = indices.offers[oi];
      offerRows[oi] = {
        id: offers[i].id,
        offeredUnits: this.packed.f64s[marketOfferUnitsSlot(this.packed, i)],
        deliveredUnits: values[accounts.length + i],
      };
    }
    return {
      accounts: accountRows,
      offers: offerRows,
      orders: orderRows,
    };
  }

  readLastFullPass({
    trackCountryBooks = false,
    omitReceiptFills = true,
    skipPrices = true,
  }: FullPassOptions = {}) {
    if (!this.lastCompactOutput) throw new Error("No current compact store pass to read");
    if (trackCountryBooks || !omitReceiptFills || !skipPrices)
      throw new Error("Last market output does not contain requested receipt or prices");
    return this.decodeFullPass(this.wasmMarket.encode_last_output(), {
      trackCountryBooks,
      omitReceiptFills,
      skipPrices,
    });
  }

  private decodeFullPass(
    bytes: Uint8Array,
    { trackCountryBooks, omitReceiptFills }: FullPassOptions
  ) {
    const snapshot = this.snapshotRows();
    const rawSummary = omitReceiptFills
      ? null
      : this.wasmMarket.trade_flow_summary(this.orderKindIds, Math.max(1, this.kindLabels.length));
    const bySlot = omitReceiptFills
      ? undefined
      : new Array<ProducerMarketResult["orders"][number] | undefined>(snapshot.orders.length);
    const slotsById = this.packed.ordersSortedById ? undefined : this.compactOrder?.orders;
    const result = unpackRustMarket(
      {
        ...this.input,
        trackCountryBooks,
        omitReceiptFills,
        spilloverUnitsByOrder: this.spilloverUnitsByOrder,
        ...snapshot,
      },
      this.packed,
      bytes,
      this.templateIds.size ? this.activeOrderMask : undefined,
      bySlot ? { bySlot, slotsById } : undefined
    );
    const { orders, fills } = result.tradeReceipt;
    this.decodedOrders = bySlot
      ? { results: result.orders, buyers: orders, source: snapshot.orders, bySlot, slotsById }
      : undefined;
    if (orders.length !== snapshot.orders.length && rustBinaryFillViews.has(fills)) {
      const slots = new Uint32Array(snapshot.orders.length).fill(NONE);
      let next = 0;
      for (let i = 0; i < slots.length; i++) if (this.activeOrderMask[i]) slots[i] = next++;
      rustBinaryReceiptOrderIndices.set(fills, slots);
    }
    if (rawSummary && this.contractPairs?.length) {
      const rows = (
        this.wasmMarket as PreparedBinMarketBinding & { contract_pair_flows(): Float64Array }
      ).contract_pair_flows();
      const flows = new Map<string, number>();
      for (let i = 0; i < rows.length; i += 5) {
        const buyer = rows[i];
        const seller = rows[i + 1];
        const comm = rows[i + 2];
        const state = rows[i + 3];
        const units = rows[i + 4];
        if (!(units > 0) || !Number.isFinite(units)) continue;
        const commodity = this.packed.commList[comm];
        const scope = state === NONE ? commodity : `${commodity}@${this.packed.stateList[state]}`;
        flows.set(fundedPairFlowKey(this.accountIds[seller], this.accountIds[buyer], scope), units);
      }
      seedFundedSupplySettlementSummary(result.tradeReceipt, flows);
    }
    if (rawSummary)
      seedProducerTradeFlowSummary(
        result.tradeReceipt,
        rawSummary,
        this.kindLabels,
        snapshot.orders,
        this.activeOrderMask,
        this.accountIds,
        this.packed.countryList,
        this.packed.commList
      );
    return result;
  }

  wideSeededFills(): Map<string, { units: number; cost: number }> {
    const values = this.wasmMarket.wide_seeded_fills(this.wideBookIds);
    const out = new Map<string, { units: number; cost: number }>();
    for (let i = 0; i < values.length; i += 3)
      out.set(this.input.orders[values[i]].id, { units: values[i + 1], cost: values[i + 2] });
    return out;
  }

  private snapshotRows() {
    const { f64s, quantityGroupF64Start } = this.packed;
    let offers: ProducerOffer[] | undefined;
    for (const i of this.snapshotOfferIndices.slots) {
      const offer = this.input.offers[i];
      const units = this.offerUnits[i];
      if (!Object.is(units, offer.units)) {
        (offers ??= this.input.offers.slice())[i] = { ...offer, units };
      }
    }
    let orders: PurchaseOrder[] | undefined;
    const groups = new Map<string, NonNullable<PurchaseOrder["quantityGroup"]>>();
    for (const group of this.snapshotQtyGroups.slots)
      for (const index of this.ordersByQtyGroup.get(group) ?? [])
        this.snapshotOrderIndices.add(index);
    for (const i of this.snapshotOrderIndices.slots) {
      const original = this.input.orders[i];
      const order = this.buyerOrders.get(original.id) ?? original;
      const slot = marketOrderUnitsSlot(this.packed, i);
      const units = f64s[slot];
      const maximumSpend = order.maximumSpend == null ? undefined : f64s[slot + 2];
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
      if (
        order !== original ||
        !Object.is(units, order.units) ||
        !Object.is(maximumSpend, order.maximumSpend) ||
        quantityGroup !== baseGroup
      ) {
        (orders ??= this.input.orders.slice())[i] = {
          ...order,
          units,
          ...(maximumSpend !== undefined ? { maximumSpend } : {}),
          ...(quantityGroup ? { quantityGroup } : {}),
        };
      }
    }
    return { offers: offers ?? this.input.offers, orders: orders ?? this.input.orders };
  }
}

type PlanningInput = Pick<
  import("./planningTables").PlanningInputRow,
  "orderIds" | "reserved" | "unitsPerOutput" | "stock" | "orderIndexOffset" | "orderIndexData"
>;

export function bindPreparedProductionMarket(
  market: PreparedRustMarket,
  input: {
    cash: ReadonlyMap<string, number>;
    credit: Readonly<Record<string, number>>;
    dirtyCreditIds: Set<string>;
    dirtyPlans: Map<number, number>;
    excludedBuyers: ReadonlySet<string>;
    plannedById: ReadonlyMap<string, number>;
    plans: readonly { id: string; accountId: string }[];
    planInputs: readonly (readonly PlanningInput[])[];
    staticOfferCount: number;
    outputOffers: readonly { planId: string; stock: number; unitsPerOutput: number }[];
  }
) {
  const {
    cash,
    credit,
    dirtyCreditIds,
    dirtyPlans,
    excludedBuyers,
    plannedById,
    plans,
    planInputs,
    staticOfferCount,
    outputOffers,
  } = input;
  const sites = new Array<{ last: number; inputs: readonly PlanningInput[]; offers: number[] }>(
    plans.length
  );
  const offersById = new Map<string, number[]>();
  for (let i = 0; i < plans.length; i++) {
    const p = plans[i];
    const offersList: number[] = [];
    sites[i] = {
      last: plannedById.get(p.id)!,
      inputs: excludedBuyers.has(p.accountId) ? [] : planInputs[i],
      offers: offersList,
    };
    offersById.set(p.id, offersList);
  }
  const creditKeys = Object.keys(credit);
  const creditAccounts = new Array<{ id: string; index: number }>(creditKeys.length);
  const creditIndexById = new Map<string, number>();
  for (let i = 0; i < creditKeys.length; i++) {
    const id = creditKeys[i];
    const index = market.accountIndex(id)!;
    creditAccounts[i] = { id, index };
    creditIndexById.set(id, index);
  }
  for (let index = 0; index < outputOffers.length; index++) {
    offersById.get(outputOffers[index].planId)!.push(index);
  }
  dirtyPlans.clear();
  dirtyCreditIds.clear();
  const patch = () => {
    for (const [pi, current] of dirtyPlans) {
      const plan = sites[pi];
      if (Object.is(plan.last, current)) continue;
      plan.last = current;
      const planOffers = plan.offers;
      for (let oi = 0; oi < planOffers.length; oi++) {
        const index = planOffers[oi];
        const offer = outputOffers[index];
        market.setOfferUnits(
          staticOfferCount + index,
          offer.stock + current * offer.unitsPerOutput
        );
      }
      const inputs = plan.inputs;
      for (let ri = 0; ri < inputs.length; ri++) {
        const recipe = inputs[ri];
        const units = Math.max(0, current * recipe.unitsPerOutput - recipe.stock);
        const { orderIndexData, orderIndexOffset, orderIds } = recipe;
        market.setOrderUnits(
          orderIndexData[orderIndexOffset],
          units,
          orderIds.length > 1 ? units : undefined
        );
        for (let i = 1; i < orderIds.length; i++) {
          const limit = recipe.reserved![i - 1].reservation.units;
          market.setOrderUnits(orderIndexData[orderIndexOffset + i], Math.min(units, limit));
        }
      }
    }
    dirtyPlans.clear();
    for (const id of dirtyCreditIds) {
      const index = creditIndexById.get(id);
      if (index !== undefined) market.setAccountCredit(index, credit[id] ?? 0);
    }
    dirtyCreditIds.clear();
  };
  let cashDirty = true;
  const patchCash = () => {
    patch();
    if (!cashDirty) return;
    let index = 0;
    for (const value of cash.values()) market.setAccountCash(index++, value);
    cashDirty = false;
  };
  return {
    dispose: () => market.dispose(),
    invalidateOpeningCash: () => {
      cashDirty = true;
    },
    settlePlanningPass: () => {
      patch();
      return market.settlePlanningPass();
    },
    settleFullPass: (options: FullPassOptions) => {
      patchCash();
      return market.settleFullPass(options);
    },
    settleCompactPreviewPass: (includeSeededFills: boolean) => {
      patchCash();
      return market.settleCompactPreviewPass(includeSeededFills);
    },
    readLastCompactPreviewPass: () => market.readLastCompactPreviewPass(),
    settleCreditPass: (includeSeededFills?: boolean) => {
      patchCash();
      return market.settleCreditPass(includeSeededFills);
    },
    settlePlanningCreditPass: () => {
      patchCash();
      return market.settlePlanningCreditPass();
    },
    readPlanningOutputs: () => market.readPlanningOutputs(),
    settleStorePass: (recordCompactFallback?: boolean) => {
      patchCash();
      return market.settleStorePass(recordCompactFallback);
    },
    patchBuyerOrdersIfCompatible: (orders: readonly PurchaseOrder[]) =>
      market.patchBuyerOrdersIfCompatible(orders),
    patchDirtyBuyerOrdersIfCompatible: (orders: readonly PurchaseOrder[]) =>
      market.patchDirtyBuyerOrdersIfCompatible(orders),
    patchResidualOrdersOnly: (orders: readonly PurchaseOrder[]) =>
      market.patchResidualOrdersOnly(orders),
    get supportsAfterMarketSplit() {
      return market.supportsAfterMarketSplit;
    },
    settleUntilAfterMarket: (options: FullPassOptions) => {
      patchCash();
      return market.settleUntilAfterMarket(options);
    },
    patchAfterMarketOrders: (orders: readonly PurchaseOrder[]) =>
      market.patchAfterMarketOrders(orders),
    finishAfterMarket: () => market.finishAfterMarket(),
    patchSpilloverUnits: (units: ReadonlyMap<string, number>) => market.patchSpilloverUnits(units),
    orderIndex: (id: string) => market.orderIndex(id),
    orderLookupsFor: (result: ProducerMarketResult) => market.orderLookupsFor(result),
    setAccountCredit: (index: number, value: number) => market.setAccountCredit(index, value),
    creditAccounts,
  };
}
