/** Compare the old two group passes with a shared close on identical synthetic receipts. */
import assert from "node:assert/strict";
import {
  planFundedGroupSupplyRebates,
  prepareGroupSettlement,
  summarizeFundedGroupSupply,
  type FundedGroupMember,
  type FundedGroupReservationMeta,
} from "@/lib/corporations/groups/rules/fundedGroupSupply";
import { collectBuyerTrades } from "@/lib/market/producerMarket/collectBuyerTrades";
import type { ProducerTradeReceipt } from "@/lib/market/producerMarket/producerQuotes";

function fixture(count: number, groupEvery: number) {
  const members = new Map<string, FundedGroupMember>();
  for (const id of ["mill", "factory"])
    members.set(id, {
      id,
      rootId: "mill",
      policy: "members",
      operator: "npp",
      vacant: false,
      stateOwned: false,
      ceoId: id,
    });
  const reservationMetaByOrderId = new Map<string, FundedGroupReservationMeta>();
  const lane = { commodity: "steel", book: "world" };
  const offers = Array.from({ length: 32 }, (_, i) => ({
    ...lane,
    id: String(i),
    accountId: i ? "outside" : "mill",
    units: count,
    unitPrice: 3,
  }));
  const orders = Array.from({ length: count }, (_, i) => {
    const id = "order" + i;
    const group = i % groupEvery === 0;
    if (group)
      reservationMetaByOrderId.set(id, {
        rootId: "mill",
        supplierCorpId: "mill",
        buyerCorpId: "factory",
        commodity: "steel",
        channel: "group",
      });
    return {
      ...lane,
      id,
      accountId: group ? "factory" : "other",
      units: 1,
      maximumUnitPrice: 3,
      ...(group ? { supplierOfferId: "0" } : {}),
    };
  });
  const fills: ProducerTradeReceipt["fills"] = orders.map((o) => ({
    orderId: o.id,
    units: 1,
    unitPrice: 3,
    kind: "sale",
  }));
  let passes = 0;
  const tradeReceipt = {
    turn: 1,
    offers,
    orders,
    tradeCount: count,
    get fills() {
      passes++;
      return fills;
    },
  };
  const common = {
    turn: 1,
    tradeReceipt,
    members,
    reservationMetaByOrderId,
    rootByCorpId: new Map([
      ["mill", "mill"],
      ["factory", "mill"],
    ]),
    membersByRootId: new Map([["mill", ["mill", "factory"]]]),
    discountByRootId: new Map([["mill", 0.4]]),
    policyByRootId: new Map([["mill", "members" as const]]),
    blockedLanesByRoot: new Map(),
  };
  return (shared: boolean) => {
    passes = 0;
    const input = {
      ...common,
      closingCash: new Map([
        ["mill", count],
        ["factory", 0],
      ]),
    };
    const start = performance.now();
    const result = (() => {
      if (shared) {
        const group = prepareGroupSettlement(input);
        collectBuyerTrades(tradeReceipt, group);
        return group.finish();
      }
      const planned = planFundedGroupSupplyRebates(input);
      const summaries = summarizeFundedGroupSupply({
        ...input,
        settledRebateByFlowKey: planned.settledRebateByFlowKey,
      });
      return { planned, summaries };
    })();
    const ms = performance.now() - start;
    assert.equal(passes, shared ? 1 : 2);
    return { ms, output: { ...result, cash: input.closingCash } };
  };
}

for (const count of [2_000, 20_000]) {
  for (const groupEvery of [10, 1]) {
    const run = fixture(count, groupEvery);
    const old: number[] = [];
    const shared: number[] = [];
    for (let i = 0; i < 11; i++) {
      const first = run(i % 2 === 0);
      const second = run(i % 2 !== 0);
      assert.deepEqual(first.output, second.output);
      if (i < 2) continue;
      old.push(i % 2 ? first.ms : second.ms);
      shared.push(i % 2 ? second.ms : first.ms);
    }
    const median = (a: number[]) => a.sort((x, y) => x - y)[4].toFixed(2);
    console.log({
      orders: count,
      groupPct: 100 / groupEvery,
      separateMs: median(old),
      sharedMs: median(shared),
    });
  }
}
