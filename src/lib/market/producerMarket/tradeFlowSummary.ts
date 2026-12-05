/**
 * Single-pass WeakMap-cached summary of settled trade flows on a
 * ProducerTradeReceipt.
 *
 * Producer operating results, closing tariffs, automation levies, and realised
 * supplier prices all aggregate the same settled trade receipt. Accumulating
 * into flat typed arrays indexed by offer/order/route keeps the 10M-trade hot
 * loop free of string allocations and hash-map lookups.
 */
import { forEachProducerTradeFlowIndexed, type ProducerTradeReceipt } from "./producerQuotes";
import { fundedBuyerKind } from "./fundedBuyerDemandRules";

export interface CrossBorderSaleBucket {
  buyerAccountId: string;
  buyerCountry: string;
  sellerCountry: string;
  commodity: string;
  amount: number;
}

export interface OrderSaleTotal {
  orderId: string;
  buyerAccountId: string;
  amount: number;
}

export interface ProducerTradeFlowSummary {
  /** Outside sales per offerId, broken down by buyer kind. */
  soldToByOffer: Map<string, Record<string, number>>;
  /** Aggregated cross-border sales for tariff calculation. */
  crossBorderSales: CrossBorderSaleBucket[];
  /** Aggregated sale spend per orderId for automation levy calculation. */
  saleAmountByOrderId: OrderSaleTotal[];
  /** Per-supplier realised unit price by scope (`commodity` and `commodity@stateId`). */
  realisedSupplierPrices: Map<string, Map<string, number>>;
}

const summaryCache = new WeakMap<ProducerTradeReceipt, ProducerTradeFlowSummary>();

export function seedProducerTradeFlowSummary(
  receipt: ProducerTradeReceipt,
  raw: Float64Array,
  kindLabels: readonly string[],
  sourceOrders: ProducerTradeReceipt["orders"],
  accounts: readonly string[],
  countryCodes: readonly string[],
  commodityCodes: readonly string[]
): void {
  const offers = receipt.offers;
  const kindStride = Math.max(1, kindLabels.length);
  let pos = 0;
  const crossCount = raw[pos++];
  const soldByKind = raw.subarray(pos, (pos += offers.length * kindStride));
  const saleUnits = raw.subarray(pos, (pos += offers.length));
  const saleAmount = raw.subarray(pos, (pos += offers.length));
  const orderAmount = raw.subarray(pos, (pos += sourceOrders.length));
  if (raw.length !== pos + crossCount * 5) throw new Error("Invalid Rust trade flow summary");
  const soldToByOffer = new Map<string, Record<string, number>>();
  const priceSums = new Map<string, Map<string, { units: number; amount: number }>>();
  const addPrice = (supplier: string, scope: string, units: number, amount: number) => {
    let bySupplier = priceSums.get(supplier);
    if (!bySupplier) priceSums.set(supplier, (bySupplier = new Map()));
    let row = bySupplier.get(scope);
    if (!row) {
      row = { units: 0, amount: 0 };
      bySupplier.set(scope, row);
    }
    row.units += units;
    row.amount += amount;
  };
  for (let i = 0; i < offers.length; i++) {
    const offer = offers[i]!;
    const base = i * kindStride;
    let soldRow: Record<string, number> | undefined;
    for (let k = 0; k < kindLabels.length; k++) {
      const units = soldByKind[base + k]!;
      if (units > 0) {
        if (!soldRow) soldRow = {};
        soldRow[kindLabels[k]!] = units;
      }
    }
    if (soldRow) soldToByOffer.set(offer.id, soldRow);
    const units = saleUnits[i]!;
    const amount = saleAmount[i]!;
    if (units > 0 && amount > 0) {
      addPrice(offer.accountId, offer.commodity, units, amount);
      if (offer.stateId)
        addPrice(offer.accountId, `${offer.commodity}@${offer.stateId}`, units, amount);
    }
  }
  const realisedSupplierPrices = new Map<string, Map<string, number>>();
  for (const [supplier, byScope] of priceSums) {
    const prices = new Map<string, number>();
    for (const [scope, row] of byScope) prices.set(scope, row.amount / row.units);
    realisedSupplierPrices.set(supplier, prices);
  }
  const activeOrders = new Set(receipt.orders.map((order) => order.id));
  const saleAmountByOrderId: OrderSaleTotal[] = [];
  for (let i = 0; i < sourceOrders.length; i++) {
    const amount = orderAmount[i]!;
    const order = sourceOrders[i]!;
    if (amount > 0 && activeOrders.has(order.id))
      saleAmountByOrderId.push({ orderId: order.id, buyerAccountId: order.accountId, amount });
  }
  const crossBorderSales: CrossBorderSaleBucket[] = [];
  for (let i = 0; i < crossCount; i++) {
    const account = raw[pos++];
    const buyer = raw[pos++];
    const seller = raw[pos++];
    const commodity = raw[pos++];
    const amount = raw[pos++];
    crossBorderSales.push({
      buyerAccountId: accounts[account]!,
      buyerCountry: countryCodes[buyer]!,
      sellerCountry: countryCodes[seller]!,
      commodity: commodityCodes[commodity]!,
      amount,
    });
  }
  summaryCache.set(receipt, {
    soldToByOffer,
    crossBorderSales,
    saleAmountByOrderId,
    realisedSupplierPrices,
  });
}

/** Returns the cached single-pass summary for `receipt`, computing it once on miss. */
export function summarizeProducerTradeFlows(
  receipt: ProducerTradeReceipt
): ProducerTradeFlowSummary {
  const existing = summaryCache.get(receipt);
  if (existing) return existing;

  const offers = receipt.offers;
  const orders = receipt.orders;
  const offerCount = offers.length;
  const orderCount = orders.length;

  // Map buyer labels, accounts, countries, and commodities to small dense ints.
  const kindLabels: string[] = [];
  const kindIdByLabel = new Map<string, number>();
  const buyerKindByAccount = new Map<string, number>();
  const buyerIdxByAccount = new Map<string, number>();
  const buyerAccounts: string[] = [];
  const countryIdByCode = new Map<string, number>();
  const countries: string[] = [];
  const commIdByCode = new Map<string, number>();
  const commodities: string[] = [];

  const internCountry = (code: string | undefined): number => {
    if (!code) return -1;
    let id = countryIdByCode.get(code);
    if (id === undefined) {
      id = countries.length;
      countries.push(code);
      countryIdByCode.set(code, id);
    }
    return id;
  };
  const internComm = (code: string): number => {
    let id = commIdByCode.get(code);
    if (id === undefined) {
      id = commodities.length;
      commodities.push(code);
      commIdByCode.set(code, id);
    }
    return id;
  };

  const offerSellerCountry = new Int32Array(offerCount);
  const offerAccountIdx = new Int32Array(offerCount);
  for (let i = 0; i < offerCount; i++) {
    const o = offers[i]!;
    offerSellerCountry[i] = internCountry(o.countryId);
    let aIdx = buyerIdxByAccount.get(o.accountId);
    if (aIdx === undefined) {
      aIdx = buyerAccounts.length;
      buyerAccounts.push(o.accountId);
      buyerIdxByAccount.set(o.accountId, aIdx);
    }
    offerAccountIdx[i] = aIdx;
  }

  const orderBuyerKind = new Int32Array(orderCount);
  const orderBuyerIdx = new Int32Array(orderCount);
  const orderBuyerCountry = new Int32Array(orderCount);
  const orderCommIdx = new Int32Array(orderCount);
  for (let i = 0; i < orderCount; i++) {
    const o = orders[i]!;
    let kId = buyerKindByAccount.get(o.accountId);
    if (kId === undefined) {
      const label = fundedBuyerKind(o.accountId) ?? "companies";
      let lid = kindIdByLabel.get(label);
      if (lid === undefined) {
        lid = kindLabels.length;
        kindLabels.push(label);
        kindIdByLabel.set(label, lid);
      }
      kId = lid;
      buyerKindByAccount.set(o.accountId, kId);
    }
    orderBuyerKind[i] = kId;

    let bIdx = buyerIdxByAccount.get(o.accountId);
    if (bIdx === undefined) {
      bIdx = buyerAccounts.length;
      buyerAccounts.push(o.accountId);
      buyerIdxByAccount.set(o.accountId, bIdx);
    }
    orderBuyerIdx[i] = bIdx;
    orderBuyerCountry[i] = internCountry(o.countryId);
    orderCommIdx[i] = internComm(o.commodity);
  }

  const kindStride = Math.max(1, kindLabels.length);
  const offerSoldByKind = new Float64Array(offerCount * kindStride);
  const offerSaleUnits = new Float64Array(offerCount);
  const offerSaleAmount = new Float64Array(offerCount);
  const orderSaleAmount = new Float64Array(orderCount);

  // Integer-keyed cross-border accumulator: safe up to 2^53.
  const ctyStride = Math.max(1, countries.length);
  const commStride = Math.max(1, commodities.length);
  const sCtyMult = commStride;
  const bCtyMult = ctyStride * sCtyMult;
  const buyerMult = ctyStride * bCtyMult;
  const crossBorderAmount = new Map<number, number>();
  let lastCbKey = -1;
  let lastCbAcc = 0;

  forEachProducerTradeFlowIndexed(
    receipt,
    (isSale, offerIdx, orderIdx, units, _unitPrice, amount) => {
      if (!isSale) return;

      if (units > 0) {
        const kId = orderBuyerKind[orderIdx]!;
        offerSoldByKind[offerIdx * kindStride + kId] =
          offerSoldByKind[offerIdx * kindStride + kId]! + units;

        if (
          offerAccountIdx[offerIdx] !== orderBuyerIdx[orderIdx] &&
          Number.isFinite(units) &&
          Number.isFinite(amount) &&
          amount > 0
        ) {
          offerSaleUnits[offerIdx] = offerSaleUnits[offerIdx]! + units;
          offerSaleAmount[offerIdx] = offerSaleAmount[offerIdx]! + amount;
        }
      }

      if (amount > 0) {
        orderSaleAmount[orderIdx] = orderSaleAmount[orderIdx]! + amount;
        const sCty = offerSellerCountry[offerIdx]!;
        const bCty = orderBuyerCountry[orderIdx]!;
        if (sCty >= 0 && bCty >= 0 && sCty !== bCty) {
          const key =
            orderBuyerIdx[orderIdx]! * buyerMult +
            bCty * bCtyMult +
            sCty * sCtyMult +
            orderCommIdx[orderIdx]!;
          if (key === lastCbKey) {
            lastCbAcc += amount;
          } else {
            if (lastCbKey >= 0) {
              crossBorderAmount.set(lastCbKey, (crossBorderAmount.get(lastCbKey) ?? 0) + lastCbAcc);
            }
            lastCbKey = key;
            lastCbAcc = amount;
          }
        }
      }
    }
  );
  if (lastCbKey >= 0) {
    crossBorderAmount.set(lastCbKey, (crossBorderAmount.get(lastCbKey) ?? 0) + lastCbAcc);
  }

  // Materialize compact output maps from typed arrays (O(offers + orders + crossBorder)).
  const soldToByOffer = new Map<string, Record<string, number>>();
  const priceSums = new Map<string, Map<string, { units: number; amount: number }>>();
  const addPrice = (supplier: string, scope: string, units: number, amount: number) => {
    let bySupplier = priceSums.get(supplier);
    if (!bySupplier) priceSums.set(supplier, (bySupplier = new Map()));
    let row = bySupplier.get(scope);
    if (!row) {
      row = { units: 0, amount: 0 };
      bySupplier.set(scope, row);
    }
    row.units += units;
    row.amount += amount;
  };

  for (let i = 0; i < offerCount; i++) {
    const offer = offers[i]!;
    const base = i * kindStride;
    let soldRow: Record<string, number> | undefined;
    for (let k = 0; k < kindLabels.length; k++) {
      const u = offerSoldByKind[base + k]!;
      if (u > 0) {
        if (!soldRow) soldRow = {};
        soldRow[kindLabels[k]!] = u;
      }
    }
    if (soldRow) soldToByOffer.set(offer.id, soldRow);

    const u = offerSaleUnits[i]!;
    const a = offerSaleAmount[i]!;
    if (u > 0 && a > 0) {
      addPrice(offer.accountId, offer.commodity, u, a);
      if (offer.stateId) addPrice(offer.accountId, `${offer.commodity}@${offer.stateId}`, u, a);
    }
  }

  const realisedSupplierPrices = new Map<string, Map<string, number>>();
  for (const [supplier, byScope] of priceSums) {
    const prices = new Map<string, number>();
    for (const [scope, row] of byScope) prices.set(scope, row.amount / row.units);
    realisedSupplierPrices.set(supplier, prices);
  }

  const saleAmountByOrderId: OrderSaleTotal[] = [];
  for (let i = 0; i < orderCount; i++) {
    const amount = orderSaleAmount[i]!;
    if (amount > 0) {
      const ord = orders[i]!;
      saleAmountByOrderId.push({ orderId: ord.id, buyerAccountId: ord.accountId, amount });
    }
  }

  const crossBorderSales: CrossBorderSaleBucket[] = [];
  for (const [key, amount] of crossBorderAmount) {
    const commIdx = key % sCtyMult;
    const rem1 = (key - commIdx) / sCtyMult;
    const sCty = rem1 % ctyStride;
    const rem2 = (rem1 - sCty) / ctyStride;
    const bCty = rem2 % ctyStride;
    const bIdx = (rem2 - bCty) / ctyStride;
    crossBorderSales.push({
      buyerAccountId: buyerAccounts[bIdx]!,
      buyerCountry: countries[bCty]!,
      sellerCountry: countries[sCty]!,
      commodity: commodities[commIdx]!,
      amount,
    });
  }

  const summary: ProducerTradeFlowSummary = {
    soldToByOffer,
    crossBorderSales,
    saleAmountByOrderId,
    realisedSupplierPrices,
  };
  summaryCache.set(receipt, summary);
  return summary;
}
