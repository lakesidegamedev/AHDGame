import { type SupplyContract, type WholesaleSupplier } from "@/lib/stores/rules/stock/contracts";
import { stockUnitsReconcile, stockValueReconciles } from "@/lib/stores/rules/stock/stockLedger";
import { receiveRestock, runShelfTurn, type RetailTurnInput } from "@/lib/stores/rules/stock/turn";
import { settleStockOrders } from "./stockOrders";

/**
 * Alternative to pass-through for an isolated country book in one currency.
 * Supply must be uncommitted and budgets already funded. Never replay a paid
 * household receipt as fresh supply. Cash movements here are for goods only,
 * before payroll, freight and other operating costs posted elsewhere.
 */
export function settleOwnedStock(
  input: Omit<RetailTurnInput, "transition"> & {
    turn: number;
    transition?: never;
    funds: ReadonlyMap<string, { cash: number; reserve: number }>;
    suppliers: readonly WholesaleSupplier[];
    contracts: readonly SupplyContract[];
  }
) {
  const owners = new Map(input.stores.map((s) => [s.id, s.ownerId]));
  if (
    input.transition ||
    owners.size !== input.stores.length ||
    new Set(input.stateIds).size !== input.stateIds.length
  )
    throw new Error("Overlapping store budgets");
  const ownerCashChange = new Map<string, number>();
  const limits = new Map<string, number>();
  for (const owner of owners.values()) {
    const f = input.funds.get(owner);
    if (!f || !Number.isFinite(f.cash) || !Number.isFinite(f.reserve) || f.reserve < 0)
      throw new Error("Missing store funding");
    ownerCashChange.set(owner, 0);
    limits.set(owner, Math.max(0, f.cash - f.reserve));
  }
  const turn = runShelfTurn(input);
  // Reserve at the worst permitted price before orders compete. Captive transfers
  // use the market price even above the bid ceiling. Release unused room on close.
  const wanted = new Map<string, number>();
  for (const order of turn.orders) {
    const maxCost = order.units * Math.max(input.wholesale[order.good], order.bidCeiling);
    wanted.set(order.ownerId, (wanted.get(order.ownerId) ?? 0) + maxCost);
  }
  const orders = turn.orders.map((o) => ({
    ...o,
    units: o.units * Math.min(1, limits.get(o.ownerId)! / wanted.get(o.ownerId)!),
  }));
  const { fills, suppliers, directSpend, directByState, receipt, accounts } = settleStockOrders({
    turn: input.turn,
    limits,
    orders,
    channels: turn.channels,
    wholesale: input.wholesale,
    suppliers: input.suppliers,
    contracts: input.contracts,
  });
  const closed = receiveRestock(turn, fills);
  const tax = turn.sales.reduce((n, s) => n + (s.taxCollected ?? 0), 0);
  let householdSpend = tax + directSpend;
  const purchases = new Map<string, number>();
  const shelfSales = new Map<string, number>();
  for (const l of closed.ledgers) {
    const owner = owners.get(l.storeId)!;
    const total = (purchases.get(owner) ?? 0) + l.purchases;
    if (!stockValueReconciles(l) || !stockUnitsReconcile(l) || total > limits.get(owner)! + 1e-6)
      throw new Error("Unfunded stock receipt");
    purchases.set(owner, total);
    shelfSales.set(owner, (shelfSales.get(owner) ?? 0) + l.salesRevenue);
    householdSpend += l.salesRevenue;
  }
  let externalSupplierCash = 0;
  for (const a of accounts) {
    if (!limits.has(a.id)) continue;
    ownerCashChange.set(a.id, a.cash - limits.get(a.id)! + (shelfSales.get(a.id) ?? 0));
  }
  for (const [i, s] of suppliers.entries()) {
    const owner = input.suppliers[i].ownerId;
    if (!owner || !limits.has(owner)) externalSupplierCash += s.revenue;
  }
  const householdByState = new Map<string, number>();
  for (const s of turn.sales)
    householdByState.set(
      s.stateId,
      (householdByState.get(s.stateId) ?? 0) + s.revenue + (s.taxCollected ?? 0)
    );
  for (const [state, cost] of directByState)
    householdByState.set(state, (householdByState.get(state) ?? 0) + cost);
  const receipts =
    tax + externalSupplierCash + Array.from(ownerCashChange.values()).reduce((a, b) => a + b, 0);
  if (
    !Number.isFinite(receipts) ||
    !Number.isFinite(householdSpend) ||
    Math.abs(receipts - householdSpend) >
      Math.max(1e-6, 1e-10 * (householdSpend + externalSupplierCash))
  )
    throw new Error("Retail payments do not balance");
  return {
    ...closed,
    receipt,
    householdByState,
    orders,
    fills,
    suppliers,
    ownerCashChange,
    householdSpend,
    directSpend,
    tax,
    externalSupplierCash,
  };
}

export type StockBook = {
  world: string;
  country: string;
  turn: number;
  stores: RetailTurnInput["stores"];
  cash: ReadonlyMap<string, number>;
  last?: ReturnType<typeof settleOwnedStock>;
};

/** Close one country and return its cash, shelves and receipt together.
 * A retry sees the committed snapshot. Older previews cannot seed this book. */
export function closeStockBook(
  book: StockBook,
  input: Omit<Parameters<typeof settleOwnedStock>[0], "stores" | "funds"> & {
    world: string;
    country: string;
    treasury: string;
    householdByState: ReadonlyMap<string, string>;
    reserves: ReadonlyMap<string, number>;
  }
): StockBook {
  if (
    input.world !== book.world ||
    input.country !== book.country ||
    !Number.isSafeInteger(input.turn)
  )
    throw new Error("Wrong retail market");
  if (book.turn >= input.turn) return book;
  if (input.turn !== book.turn + 1) throw new Error("Missing retail turn");
  const cash = new Map(book.cash);
  function move(id: string, delta: number) {
    const before = cash.get(id);
    if (before == null || !Number.isFinite(before + delta) || before + delta < -1e-7)
      throw new Error("Unfunded retail account");
    cash.set(id, before + delta);
  }
  const funds = new Map<string, { cash: number; reserve: number }>();
  for (const s of book.stores) {
    const cashNow = cash.get(s.ownerId),
      reserve = input.reserves.get(s.ownerId);
    if (cashNow == null || reserve == null) throw new Error("Missing store funds");
    funds.set(s.ownerId, { cash: cashNow, reserve });
  }
  const wallets = new Set<string>();
  for (const state of input.stateIds) {
    const id = input.householdByState.get(state);
    if (!id || wallets.has(id) || funds.has(id) || id === input.treasury)
      throw new Error("Invalid household account");
    wallets.add(id);
    const budget = Object.values(input.budgets[state] ?? {}).reduce((n, x) => n + x, 0);
    if (!Number.isFinite(budget) || budget < 0 || budget > (cash.get(id) ?? -1))
      throw new Error("Unfunded household budget");
  }
  const last = settleOwnedStock({ ...input, funds, stores: book.stores });
  for (const [state, amount] of last.householdByState)
    move(input.householdByState.get(state)!, -amount);
  for (const [id, delta] of last.ownerCashChange) move(id, delta);
  for (const [i, s] of last.suppliers.entries()) {
    const supplier = input.suppliers[i];
    const id = supplier.ownerId ?? JSON.stringify(["import", supplier.id]);
    if (wallets.has(id) || id === input.treasury) throw new Error("Invalid supplier account");
    if (!funds.has(id) && s.revenue > 0) move(id, s.revenue);
  }
  if (funds.has(input.treasury)) throw new Error("Invalid treasury");
  move(input.treasury, last.tax);
  return { ...book, turn: input.turn, cash, stores: last.stores, last };
}
