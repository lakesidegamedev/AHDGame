import { settleProducerMarket } from "@/lib/market/producerMarket/rules";
import { producerTrades, type PurchaseOrder } from "@/lib/market/producerMarket/producerQuotes";
import {
  clearWholesaleWithSuppliers,
  type WholesaleSupplier,
  type SupplyContract,
  type ContractedFill,
} from "@/lib/stores/rules/stock/contracts";
import type { RestockOrder, RetailChannelRow } from "@/lib/stores/rules/stock/turn";
import { STORE_GOODS, type StoreGood } from "@/lib/stores/rules/stock/types";

/** One funded order book for captive transfers, optional supply deals, direct
 * purchases and automatic restocking. Only delivered receipt legs reach shelves. */
export function settleStockOrders(input: {
  turn: number;
  limits: ReadonlyMap<string, number>;
  orders: readonly RestockOrder[];
  channels: readonly RetailChannelRow[];
  wholesale: Readonly<Record<StoreGood, number>>;
  suppliers: readonly WholesaleSupplier[];
  contracts: readonly SupplyContract[];
}) {
  const accounts = new Map(input.limits);
  const offers = input.suppliers.map((s) => {
    const id = JSON.stringify([s.id, s.good]);
    const accountId = s.ownerId ?? JSON.stringify(["import", s.id]);
    if (!accounts.has(accountId)) accounts.set(accountId, 0);
    return {
      id,
      accountId,
      commodity: s.good,
      book: "world",
      units: s.outputUnits,
      unitPrice: s.askPrice,
      internalUnitPrice: input.wholesale[s.good],
    };
  });
  if (
    new Set(offers.map((o) => o.id)).size !== offers.length ||
    offers.some(
      (o) =>
        !Number.isFinite(o.units) ||
        o.units < 0 ||
        !Number.isFinite(o.unitPrice) ||
        o.unitPrice <= 0
    )
  )
    throw new Error("Invalid wholesale supply");
  const orders: PurchaseOrder[] = [];
  const destinations = new Map<string, RestockOrder>();
  const deals = new Map<string, ContractedFill>();
  const direct = new Map<string, string>();
  for (const good of STORE_GOODS) {
    const marketPrice = input.wholesale[good];
    if (!(marketPrice > 0 && Number.isFinite(marketPrice)))
      throw new Error("Invalid wholesale price");
    const suppliers = input.suppliers.filter((s) => s.good === good && s.outputUnits > 0);
    if (!suppliers.length) continue;
    // Use existing chain contract splits as requests only, leaving spot sales
    // to the same funded matcher as every other purchase.
    const named = clearWholesaleWithSuppliers({
      good,
      marketPrice,
      suppliers: suppliers.map((s) => ({ ...s, sellToRetailPool: false })),
      contracts: input.contracts,
      orders: input.orders,
    }).fills;
    const open = suppliers
      .filter((s) => s.sellToRetailPool)
      .map((s) => JSON.stringify([s.id, good]));
    for (const row of input.orders) {
      if (row.good !== good || row.units <= 0) continue;
      const id = JSON.stringify(["restock", row.storeId, good]);
      const common = {
        commodity: good,
        book: "world",
        accountId: row.ownerId,
        internalAccountingSiteId: row.storeId,
        quantityGroup: { id, maximumUnits: row.units },
      };
      for (const fill of named) {
        if (fill.storeId !== row.storeId) continue;
        const key = JSON.stringify([id, fill.supplierId, fill.contractId, orders.length]);
        orders.push({
          ...common,
          id: key,
          units: fill.units,
          supplierOfferId: JSON.stringify([fill.supplierId, good]),
          maximumUnitPrice: fill.unitCost,
          contractUnitPrice: fill.unitCost,
        });
        destinations.set(key, row);
        deals.set(key, fill);
      }
      if (open.length) {
        orders.push({
          ...common,
          id,
          units: row.units,
          maximumUnitPrice: row.bidCeiling,
          eligibleOfferIds: open,
          fairShare: true,
        });
        destinations.set(id, row);
      }
    }
    const low = Math.min(...suppliers.map((s) => s.askPrice));
    const high = Math.max(...suppliers.map((s) => s.askPrice));
    for (const c of input.channels) {
      if (c.good !== good || !(c.directSpendWanted > 0)) continue;
      const id = JSON.stringify(["direct", c.stateId, good]);
      if (accounts.has(id)) throw new Error("Overlapping household budget");
      direct.set(id, c.stateId);
      accounts.set(id, c.directSpendWanted);
      orders.push({
        accountId: id,
        id,
        commodity: good,
        book: "world",
        units: c.directSpendWanted / low,
        maximumUnitPrice: high,
        maximumSpend: c.directSpendWanted,
        fairShare: true,
      });
    }
  }
  const market = settleProducerMarket({
    turn: input.turn,
    accounts: Array.from(accounts, ([id, cash]) => ({ id, cash })),
    offers: offers.filter((o) => o.units > 0),
    orders,
  });
  const fills: ContractedFill[] = [];
  const supplierIds = new Map(offers.map((offer, i) => [offer.id, input.suppliers[i].id]));
  for (const trade of producerTrades(market.tradeReceipt)) {
    const row = destinations.get(trade.orderId);
    if (!row) continue;
    const deal = deals.get(trade.orderId);
    fills.push({
      storeId: row.storeId,
      supplierId: supplierIds.get(trade.offerId)!,
      good: row.good,
      units: trade.units,
      unitCost: trade.kind === "internalTransfer" ? input.wholesale[row.good] : trade.unitPrice,
      channel: deal?.channel ?? "open_pool",
      contractId: deal?.contractId,
    });
  }
  const sold = new Map(market.offers.map((o) => [o.id, o]));
  const suppliers = input.suppliers.map((s, i) => {
    const result = sold.get(offers[i].id);
    return {
      supplierId: s.id,
      good: s.good,
      revenue: result?.revenue ?? 0,
      delivered: result?.deliveredUnits ?? 0,
    };
  });
  const directSpend = market.orders.filter((o) => direct.has(o.id)).reduce((n, o) => n + o.cost, 0);
  const directByState = new Map<string, number>();
  for (const o of market.orders) {
    const state = direct.get(o.id);
    if (state) directByState.set(state, (directByState.get(state) ?? 0) + o.cost);
  }
  return {
    fills,
    suppliers,
    directSpend,
    directByState,
    receipt: market.tradeReceipt,
    accounts: market.accounts,
  };
}
