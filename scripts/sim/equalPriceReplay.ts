import { competitionWeights } from "@/lib/corporations/groups/rules/competitionTrial";
import {
  forEachProducerTradeFlowIndexed,
  type ProducerTradeReceipt,
} from "@/lib/market/producerMarket/producerQuotes";
import { marketAccountKind } from "@/lib/market/producerMarket/marketAttributionRules";

interface Seller {
  units: number;
  spare: number;
  offers: Set<number>;
  request: number;
}

/** Try an equal group share on part of a tied purchase. Preserve the rest of each supplier's sales. */
export function replayEqualPrices(
  receipt: ProducerTradeReceipt,
  groupIds: ReadonlyMap<string, string>,
  unsoldByOffer: ReadonlyMap<string, number>,
  fraction: number,
  priorGroupShares?: ReadonlyMap<string, number>
) {
  if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)
    throw new Error("Invalid order fraction");
  const weights =
    priorGroupShares &&
    new Map([...priorGroupShares].map(([group, share]) => [group, competitionWeights(share)]));
  const spare = receipt.offers.map((o) => {
    const free = unsoldByOffer.get(o.id) ?? 0;
    if (!Number.isFinite(free) || free < 0 || free > o.units + 1e-6)
      throw new Error("Invalid unsold stock");
    return Math.min(o.units, free);
  });
  const blocked = new Set<string>();
  for (const f of receipt.fills)
    if (f.grid || f.spillBook || (f.reservedUnits != null && f.reservedUnits !== f.units))
      blocked.add(f.orderId);
  const owners = receipt.offers.map((o) => groupIds.get(o.accountId));
  const buyers = receipt.orders.map((o) => groupIds.get(o.accountId));
  const allowed = receipt.orders.map((o, i) => {
    const kind = buyers[i] ? "company" : marketAccountKind(o.accountId);
    return (
      !blocked.has(o.id) &&
      !o.afterMarket &&
      o.supplierOfferId == null &&
      o.contractUnitPrice == null &&
      (buyers[i] != null || kind === "households" || kind === "publicBuyer")
    );
  });
  const change = new Map<string, number>();
  const lanes = new Map<string, { price: number; sellers: Map<string, Seller> }>();
  const laneKeys = receipt.offers.map((o) =>
    o.countryId && o.stateId && o.deliverableUnits == null
      ? JSON.stringify([o.countryId, o.stateId, o.unitPrice])
      : null
  );
  let current = -1,
    tiedSpend = 0,
    shiftedSpend = 0,
    ties = 0;
  function flush() {
    for (const { price, sellers } of lanes.values()) {
      if (sellers.size < 2) continue;
      let total = 0;
      for (const row of sellers.values()) total += row.units;
      const equal = total / sellers.size;
      let available = 0,
        gained = 0;
      for (const [group, row] of sellers) {
        const weight = weights?.get(group);
        if (weights && !weight) continue;
        const offer = fraction * (equal - row.units);
        row.request =
          offer < 0
            ? offer * (weight?.large ?? 1)
            : Math.min(row.spare, offer * (weight?.challenger ?? 1));
        if (row.request < 0) available -= row.request;
        else gained += row.request;
      }
      ties++;
      tiedSpend += total * price;
      if (gained <= 0 || available <= 0) continue;
      const moved = Math.min(gained, available);
      shiftedSpend += moved * price;
      for (const [group, row] of sellers) {
        const delta = row.request * (moved / (row.request < 0 ? available : gained));
        change.set(group, (change.get(group) ?? 0) + delta * price);
        // Only spend original spare stock. Never count an earlier displacement as new inventory.
        if (delta > 0)
          for (const i of row.offers) spare[i] = Math.max(0, spare[i] * (1 - delta / row.spare));
      }
    }
    lanes.clear();
  }
  forEachProducerTradeFlowIndexed(receipt, (sale, i, j, units, price) => {
    if (!sale || !allowed[j] || !(units > 0) || !(price > 0)) return;
    const owner = owners[i],
      key = laneKeys[i];
    if (!owner || owner === buyers[j] || !key || price !== receipt.offers[i].unitPrice) return;
    if (current !== j) {
      flush();
      current = j;
    }
    let lane = lanes.get(key);
    if (!lane) {
      lane = { price, sellers: new Map() };
      lanes.set(key, lane);
    }
    let row = lane.sellers.get(owner);
    if (!row) {
      row = { units: 0, spare: 0, request: 0, offers: new Set() };
      lane.sellers.set(owner, row);
    }
    row.units += units;
    if (!row.offers.has(i)) {
      row.offers.add(i);
      row.spare += spare[i];
    }
  });
  flush();
  return { ties, tiedSpend, shiftedSpend, change };
}
