import { inputOrderId, outputOfferId } from "@/lib/market/producerMarket/productionInputOrders";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  advanceProducerEconomy,
  type ProductionPlan,
} from "@/lib/market/producerMarket/production";
import {
  buildFundedGroupSupplyReservations,
  planFundedGroupSupplyRebates,
  prepareGroupSettlement,
  reconcileGroupFundedSupplyChannels,
  reconcileGroupFundedSupplyValue,
  summarizeFundedGroupSupply,
  type FundedGroupMember,
} from "./fundedGroupSupply";

import { collectBuyerTrades } from "@/lib/market/producerMarket/collectBuyerTrades";

const WORLD_BOOK = "world";

function makeSteelMill(
  id: string,
  accountId: string,
  stateId: string,
  capacityUnits: number,
  askPrice: number
): ProductionPlan {
  return {
    id,
    accountId,
    stateId,
    capacityUnits,
    activeFraction: 1,
    outputMultiplier: 1,
    inputs: [],
    outputs: [
      {
        commodity: "steel",
        unitsPerOutput: 1,
        book: WORLD_BOOK,
        policy: { kind: "manual", unitPrice: askPrice },
        referenceUnitPrice: askPrice,
        storable: true,
      },
    ],
    labourCost: 10,
    otherOperatingCost: 5,
    labourRecipientAccountId: "households",
    operatingRecipientAccountId: "households",
    inputStock: [],
    outputStock: [],
  };
}

function makeFactory(
  id: string,
  accountId: string,
  stateId: string,
  capacityUnits: number,
  maxSteelPrice: number
): ProductionPlan {
  return {
    id,
    accountId,
    stateId,
    capacityUnits,
    activeFraction: 1,
    outputMultiplier: 1,
    inputs: [
      {
        commodity: "steel",
        unitsPerOutput: 1,
        book: WORLD_BOOK,
        maximumUnitPrice: maxSteelPrice,
      },
    ],
    outputs: [
      {
        commodity: "consumer_goods",
        unitsPerOutput: 1,
        book: WORLD_BOOK,
        policy: { kind: "manual", unitPrice: 30 },
        referenceUnitPrice: 30,
        storable: true,
      },
    ],
    labourCost: 10,
    otherOperatingCost: 5,
    labourRecipientAccountId: "households",
    operatingRecipientAccountId: "households",
    inputStock: [],
    outputStock: [],
  };
}

function buildScenario(policy: "independent" | "members", buyerOptedIn = true) {
  const rootId = "corp-root";
  const sisterSteelId = "corp-steel";
  const sisterAutoId = "corp-auto";
  const outsideBuyerId = "corp-outside";
  const outsideSteelId = "corp-ext-steel";

  const plans: ProductionPlan[] = [
    // Sister NPP mill produces 60 steel at ask 10.
    makeSteelMill("mill-sister", sisterSteelId, "state-a", 60, 10),
    // Sister Auto has its own small steel mill producing 20 steel (tests own-sites-first before group!).
    makeSteelMill("mill-own", sisterAutoId, "state-a", 20, 10),
    // External mill produces 30 steel at ask 12.
    makeSteelMill("mill-ext", outsideSteelId, "state-b", 30, 12),
    // Sister Auto needs 100 steel (20 own + 60 sister + 20 external).
    makeFactory("factory-sister", sisterAutoId, "state-a", 100, 15),
    // Outside competitor also wants 100 steel (would split sister mill 50/50 without group priority!).
    makeFactory("factory-outside", outsideBuyerId, "state-a", 100, 15),
  ];

  const membersByRootId = new Map<string, readonly string[]>([
    [rootId, [rootId, sisterSteelId, sisterAutoId]],
  ]);
  const rootByCorpId = new Map<string, string>([
    [rootId, rootId],
    [sisterSteelId, rootId],
    [sisterAutoId, rootId],
  ]);

  const members = new Map<string, FundedGroupMember>([
    [
      rootId,
      {
        id: rootId,
        rootId,
        ceoId: "ceo-root",
        userId: "user-root",
        operator: "player",
        vacant: false,
        stateOwned: false,
        policy,
      },
    ],
    [
      sisterSteelId,
      {
        id: sisterSteelId,
        rootId,
        ceoId: "npp-1",
        operator: "npp",
        vacant: false,
        stateOwned: false,
        policy,
      },
    ],
    [
      sisterAutoId,
      {
        id: sisterAutoId,
        rootId,
        ceoId: buyerOptedIn ? "npp-2" : "char-2",
        userId: buyerOptedIn ? undefined : "user-2",
        operator: buyerOptedIn ? "npp" : "player",
        vacant: false,
        stateOwned: false,
        policy,
      },
    ],
  ]);

  const countryByProducer = new Map<string, string>(plans.map((p) => [p.id, "US"]));
  const policyByRootId = new Map<string, "independent" | "members">([[rootId, policy]]);

  const groupPlan = buildFundedGroupSupplyReservations({
    turn: 50,
    ownSitesFirst: true,
    membersByRootId,
    rootByCorpId,
    members,
    plans,
    countryByProducer,
  });

  const economyInput = {
    turn: 50,
    accounts: [
      { id: rootId, cash: 50_000 },
      { id: sisterSteelId, cash: 50_000 },
      { id: sisterAutoId, cash: 50_000 },
      { id: outsideBuyerId, cash: 50_000 },
      { id: outsideSteelId, cash: 50_000 },
      { id: "households", cash: 200_000 },
    ],
    producers: plans,
    inputReservations: groupPlan.reservations,
    ownSitesFirst: true,
    externalOrders: [
      {
        id: "hh-goods",
        accountId: "households",
        commodity: "consumer_goods",
        book: WORLD_BOOK,
        units: 500,
        maximumUnitPrice: 40,
      },
    ],
  };

  return {
    rootId,
    sisterSteelId,
    sisterAutoId,
    outsideBuyerId,
    outsideSteelId,
    membersByRootId,
    rootByCorpId,
    members,
    policyByRootId,
    groupPlan,
    economyInput,
  };
}

describe("fundedGroupSupply rules and TS/Rust parity", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["members", "independent"] as const)(
    "replays %s deliveries only once at close",
    (policy) => {
      vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
      const s = buildScenario(policy, true);
      const result = advanceProducerEconomy(s.economyInput);
      const cash = new Map(result.accounts.map((a) => [a.id, a.cash]));
      cash.set(s.sisterSteelId, 17);
      const common = {
        ...s.groupPlan,
        ...s,
        turn: 50,
        tradeReceipt: result.tradeReceipt,
        discountByRootId: new Map([[s.rootId, 1]]),
      };
      const expected = planFundedGroupSupplyRebates({ ...common, closingCash: new Map(cash) });
      const summaries = summarizeFundedGroupSupply({
        ...common,
        settledRebateByFlowKey: expected.settledRebateByFlowKey,
      });
      let passes = 0;
      const tradeReceipt = {
        ...result.tradeReceipt,
        get fills() {
          passes++;
          return result.tradeReceipt.fills;
        },
      };
      const input = { ...common, tradeReceipt, closingCash: cash };
      const group = prepareGroupSettlement(input);
      collectBuyerTrades(tradeReceipt, group);
      const { planned: rebates, summaries: actual } = group.finish();
      expect(rebates).toEqual(expected);
      expect(actual).toEqual(summaries);
      expect(passes).toBe(1);
    }
  );

  it("keeps a priority rebate even when the buyer has no group summary row", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
    const s = buildScenario("members", true);
    const result = advanceProducerEconomy(s.economyInput);
    const cash = new Map(result.accounts.map((account) => [account.id, account.cash]));
    const input = {
      ...s.groupPlan,
      ...s,
      turn: 50,
      tradeReceipt: result.tradeReceipt,
      membersByRootId: new Map([[s.rootId, [s.sisterAutoId]]]),
      discountByRootId: new Map([[s.rootId, 1]]),
      closingCash: new Map(cash),
    };
    const expected = planFundedGroupSupplyRebates({ ...input, closingCash: cash });
    expect(expected.transfers.length).toBeGreaterThan(0);

    const group = prepareGroupSettlement(input);
    collectBuyerTrades(input.tradeReceipt, group);
    const { planned, summaries } = group.finish();
    expect(planned).toEqual(expected);
    expect(input.closingCash).toEqual(cash);
    expect(summaries.size).toBe(0);
  });

  it("gives sister subsidiaries priority at the seller's posted market ask while keeping own sites first", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
    const s = buildScenario("members", true);
    const result = advanceProducerEconomy(s.economyInput);

    const sisterFactory = result.producers.find((p) => p.id === "factory-sister")!;
    const outsideFactory = result.producers.find((p) => p.id === "factory-outside")!;

    // Sister factory receives 20 own + 60 sister priority + 10-20 external, clearly beating outside buyer.
    expect(sisterFactory.producedUnits).toBeGreaterThan(outsideFactory.producedUnits);
    expect(sisterFactory.producedUnits).toBeGreaterThanOrEqual(80);

    const summaries = summarizeFundedGroupSupply({
      turn: 50,
      tradeReceipt: result.tradeReceipt,
      membersByRootId: s.membersByRootId,
      rootByCorpId: s.rootByCorpId,
      policyByRootId: s.policyByRootId,
      reservationMetaByOrderId: s.groupPlan.reservationMetaByOrderId,
      blockedLanesByRoot: s.groupPlan.blockedLanesByRoot,
    });
    const summary = summaries.get(s.rootId)!;
    expect(summary).toBeDefined();
    expect(summary.unit).toBe("per_turn");

    const autoRow = summary.byMember.find((m) => m.memberId === s.sisterAutoId)!;
    // Own-site mill delivered 20 internal transfer BEFORE sister group priority (60).
    expect(autoRow.ownTransferUnits).toBeCloseTo(20, 6);
    expect(autoRow.groupPriorityUnits).toBeCloseTo(60, 6);
    // Settled at sister mill's posted ask (10), NOT the buyer's bid ceiling (15)!
    expect(autoRow.groupPriorityValueAnchor).toBeCloseTo(60 * 10, 6);
    expect(autoRow.externalMarketUnits).toBeGreaterThanOrEqual(0);
    // Outside competitor still receives the remaining open-market external steel.
    expect(outsideFactory.producedUnits).toBeGreaterThan(0);

    // Reconciliation invariant: every visible row sums identically to totalInputUnits!
    expect(reconcileGroupFundedSupplyChannels(autoRow)).toBeCloseTo(autoRow.totalInputUnits, 9);
    expect(reconcileGroupFundedSupplyChannels(summary.totals)).toBeCloseTo(
      summary.totals.totalInputUnits,
      9
    );
    expect(summary.byMember.reduce((sum, m) => sum + m.totalInputUnits, 0)).toBeCloseTo(
      summary.totals.totalInputUnits,
      9
    );
  });

  it.each(["no group", "another group"])(
    "reconciles own, priority and outside deliveries when the outside supplier belongs to %s",
    (membership) => {
      vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
      const s = buildScenario("members", true);
      // Abundant external supply (150) so sisterFactory buys 20 own + 60 group priority + 20 external = 100.
      const extMill = s.economyInput.producers.find((p) => p.id === "mill-ext")!;
      extMill.capacityUnits = 150;
      const result = advanceProducerEconomy(s.economyInput);

      if (membership === "another group") s.rootByCorpId.set(s.outsideSteelId, "different-root");
      const summary = summarizeFundedGroupSupply({
        turn: 50,
        tradeReceipt: result.tradeReceipt,
        membersByRootId: s.membersByRootId,
        rootByCorpId: s.rootByCorpId,
        policyByRootId: s.policyByRootId,
        reservationMetaByOrderId: s.groupPlan.reservationMetaByOrderId,
        blockedLanesByRoot: s.groupPlan.blockedLanesByRoot,
      }).get(s.rootId)!;
      const autoRow = summary.byMember.find((m) => m.memberId === s.sisterAutoId)!;

      expect(autoRow.ownTransferUnits).toBeCloseTo(20, 6);
      expect(autoRow.groupPriorityUnits).toBeCloseTo(60, 6);
      expect(autoRow.externalMarketUnits).toBeCloseTo(20, 6);
      expect(autoRow.totalInputUnits).toBeCloseTo(100, 6);
      expect(reconcileGroupFundedSupplyChannels(autoRow)).toBeCloseTo(autoRow.totalInputUnits, 9);
      expect(reconcileGroupFundedSupplyChannels(summary.totals)).toBeCloseTo(
        summary.totals.totalInputUnits,
        9
      );
    }
  );

  it("creates zero reservations and logs policy_independent when policy is independent", () => {
    const s = buildScenario("independent", true);
    expect(s.groupPlan.reservations).toEqual([]);
    expect(s.groupPlan.blockedLanesByRoot.get(s.rootId)).toEqual([
      expect.objectContaining({
        supplierId: s.sisterSteelId,
        buyerId: s.sisterAutoId,
        commodity: "steel",
        reason: "policy_independent",
      }),
    ]);
  });

  it("blocks player-run subsidiaries that have not opted in", () => {
    const s = buildScenario("members", false);
    expect(s.groupPlan.reservations).toEqual([]);
    expect(s.groupPlan.blockedLanesByRoot.get(s.rootId)).toEqual([
      expect.objectContaining({
        supplierId: s.sisterSteelId,
        buyerId: s.sisterAutoId,
        commodity: "steel",
        reason: "buyer_opted_out",
      }),
    ]);
  });

  it("matches compiled Rust/WASM and pure TypeScript settlements identically", () => {
    const s = buildScenario("members", true);

    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
    const tsResult = advanceProducerEconomy(s.economyInput);

    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const rustResult = advanceProducerEconomy(s.economyInput);

    for (const tsProd of tsResult.producers) {
      const rustProd = rustResult.producers.find((p) => p.id === tsProd.id)!;
      expect(rustProd.producedUnits).toBeCloseTo(tsProd.producedUnits, 6);
      expect(rustProd.revenue).toBeCloseTo(tsProd.revenue, 6);
      expect(rustProd.purchases).toBeCloseTo(tsProd.purchases, 6);
    }

    for (const tsAcct of tsResult.accounts) {
      const rustAcct = rustResult.accounts.find((a) => a.id === tsAcct.id)!;
      expect(rustAcct.cash).toBeCloseTo(tsAcct.cash, 6);
    }

    const tsSummary = summarizeFundedGroupSupply({
      turn: 50,
      tradeReceipt: tsResult.tradeReceipt,
      membersByRootId: s.membersByRootId,
      rootByCorpId: s.rootByCorpId,
      policyByRootId: s.policyByRootId,
      reservationMetaByOrderId: s.groupPlan.reservationMetaByOrderId,
      blockedLanesByRoot: s.groupPlan.blockedLanesByRoot,
    }).get(s.rootId)!;
    const rustSummary = summarizeFundedGroupSupply({
      turn: 50,
      tradeReceipt: rustResult.tradeReceipt,
      membersByRootId: s.membersByRootId,
      rootByCorpId: s.rootByCorpId,
      policyByRootId: s.policyByRootId,
      reservationMetaByOrderId: s.groupPlan.reservationMetaByOrderId,
      blockedLanesByRoot: s.groupPlan.blockedLanesByRoot,
    }).get(s.rootId)!;

    expect(rustSummary.totals).toEqual(tsSummary.totals);
    expect(rustSummary.flows).toEqual(tsSummary.flows);
  });

  it("supports 100% free transfers between NPP subs and parent without distorting market prices", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
    const s = buildScenario("members", true);
    const result = advanceProducerEconomy(s.economyInput);

    // Public clearing price remains honest at seller's posted ask (10), never crashed to 0.
    const steelPriceRow = result.prices.find(
      (p) => p.commodity === "steel" && p.book === WORLD_BOOK
    )!;
    expect(steelPriceRow.value / steelPriceRow.units).toBeGreaterThanOrEqual(10);

    const closingCash = new Map(result.accounts.map((a) => [a.id, a.cash]));
    const steelCashBefore = closingCash.get(s.sisterSteelId)!;
    const autoCashBefore = closingCash.get(s.sisterAutoId)!;
    const discountByRootId = new Map([[s.rootId, 1]]);

    const rebates = planFundedGroupSupplyRebates({
      tradeReceipt: result.tradeReceipt,
      rootByCorpId: s.rootByCorpId,
      members: s.members,
      discountByRootId,
      reservationMetaByOrderId: s.groupPlan.reservationMetaByOrderId,
      closingCash,
    });

    expect(rebates.transfers).toEqual([
      {
        reason: "group_supply_rebate",
        fromAccountId: s.sisterSteelId,
        toAccountId: s.sisterAutoId,
        amountAnchor: 600,
      },
    ]);
    expect(closingCash.get(s.sisterSteelId)).toBeCloseTo(steelCashBefore - 600, 6);
    expect(closingCash.get(s.sisterAutoId)).toBeCloseTo(autoCashBefore + 600, 6);
    expect([...rebates.netDeltaByCorp.values()].reduce((sum, v) => sum + v, 0)).toBeCloseTo(0, 9);

    const summary = summarizeFundedGroupSupply({
      turn: 50,
      tradeReceipt: result.tradeReceipt,
      membersByRootId: s.membersByRootId,
      rootByCorpId: s.rootByCorpId,
      policyByRootId: s.policyByRootId,
      discountByRootId,
      settledRebateByFlowKey: rebates.settledRebateByFlowKey,
      reservationMetaByOrderId: s.groupPlan.reservationMetaByOrderId,
      blockedLanesByRoot: s.groupPlan.blockedLanesByRoot,
    }).get(s.rootId)!;

    expect(summary.discountRate).toBe(1);
    expect(summary.totals.groupPriorityValueAnchor).toBeCloseTo(600, 6);
    expect(summary.totals.groupPriorityRebateAnchor).toBeCloseTo(600, 6);
    expect(summary.totals.groupPriorityNetValueAnchor).toBeCloseTo(0, 6);
    expect(reconcileGroupFundedSupplyValue(summary.totals)).toBeCloseTo(0, 9);
    expect(summary.flows[0]).toMatchObject({
      supplierId: s.sisterSteelId,
      buyerId: s.sisterAutoId,
      valueAnchor: 600,
      rebateAnchor: 600,
      netValueAnchor: 0,
      discountApplied: 1,
    });
  });

  it("indexes a shared route once and still ranks sellers by the buying plant's location", () => {
    const s = buildScenario("members");
    const mills = ["a", "b", "c"].map((state, i) =>
      makeSteelMill("mill-" + state, s.sisterSteelId, state, 20 + i, 10)
    );
    const plants = ["a", "b", "d", "c", "a", "a"].map((state, i) =>
      makeFactory("buyer-" + i, s.sisterAutoId, state, 4 + i, 12 + i)
    );
    const plans = [...mills, ...plants];
    const ids = mills.map((m) => outputOfferId(m.id, "steel"));
    const reads = vi.spyOn(ids, Symbol.iterator);
    const blocked = new Set<string>();
    const tradeChecks = vi.spyOn(blocked, "has");
    s.members.get(s.sisterAutoId)!.blockedTradeIds = blocked;
    const input = {
      ...s,
      turn: 8,
      ownSitesFirst: true,
      plans,
      maxGroupSuppliersPerInput: 1,
      countryByProducer: new Map(plans.map((p) => [p.id, p.stateId === "c" ? "CA" : "US"])),
      inputRoutes: new Map(plants.map((p, i) => [p.id, new Map([["steel", i === 5 ? [] : ids]])])),
      eligibleOffersByOrder: { [inputOrderId(plants[4].id, "steel")]: [ids[2]] },
    };
    const result = buildFundedGroupSupplyReservations(input);
    expect(result.reservations.map((r) => [r.supplierOfferId, r.units, r.unitPrice])).toEqual([
      [ids[0], 4, 12],
      [ids[1], 5, 13],
      [ids[1], 6, 14],
      [ids[2], 7, 15],
      [ids[2], 8, 16],
    ]);
    expect(result.blockedLanesByRoot.get(s.rootId)).toHaveLength(1);
    expect(reads).toHaveBeenCalledTimes(1);
    // Three distinct routes, regardless of how many plants use the first one.
    expect(tradeChecks.mock.calls.length).toBeLessThanOrEqual(3 * mills.length);
    tradeChecks.mockRestore();
    reads.mockRestore();
  });

  it("caps non-root player-run subsidiary rebates at 35% and never overdraws a low-cash supplier", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
    const s = buildScenario("members", true);
    const result = advanceProducerEconomy(s.economyInput);

    // Non-root player-run subsidiary opted in: capped at 35% (210 of 600) even at 100% group setting.
    const membersWithPlayerSub = new Map(s.members);
    membersWithPlayerSub.set(s.sisterAutoId, {
      ...s.members.get(s.sisterAutoId)!,
      operator: "player",
      userId: "other-human",
    });
    const fullCash = new Map(result.accounts.map((a) => [a.id, a.cash]));
    const capped = planFundedGroupSupplyRebates({
      tradeReceipt: result.tradeReceipt,
      rootByCorpId: s.rootByCorpId,
      members: membersWithPlayerSub,
      discountByRootId: new Map([[s.rootId, 1]]),
      reservationMetaByOrderId: s.groupPlan.reservationMetaByOrderId,
      closingCash: fullCash,
    });
    expect(capped.transfers[0]?.amountAnchor).toBeCloseTo(210, 6);

    // Low-cash supplier: rebate is bounded by available closingCash and summary reconciles truthfully.
    const lowCash = new Map(result.accounts.map((a) => [a.id, a.cash]));
    lowCash.set(s.sisterSteelId, 150);
    const bounded = planFundedGroupSupplyRebates({
      tradeReceipt: result.tradeReceipt,
      rootByCorpId: s.rootByCorpId,
      members: s.members,
      discountByRootId: new Map([[s.rootId, 1]]),
      reservationMetaByOrderId: s.groupPlan.reservationMetaByOrderId,
      closingCash: lowCash,
    });
    expect(bounded.transfers[0]?.amountAnchor).toBeCloseTo(150, 6);
    expect(lowCash.get(s.sisterSteelId)).toBeCloseTo(0, 6);

    const summary = summarizeFundedGroupSupply({
      turn: 50,
      tradeReceipt: result.tradeReceipt,
      membersByRootId: s.membersByRootId,
      rootByCorpId: s.rootByCorpId,
      policyByRootId: s.policyByRootId,
      discountByRootId: new Map([[s.rootId, 1]]),
      settledRebateByFlowKey: bounded.settledRebateByFlowKey,
      reservationMetaByOrderId: s.groupPlan.reservationMetaByOrderId,
      blockedLanesByRoot: s.groupPlan.blockedLanesByRoot,
    }).get(s.rootId)!;
    expect(summary.totals.groupPriorityRebateAnchor).toBeCloseTo(150, 6);
    expect(summary.totals.groupPriorityNetValueAnchor).toBeCloseTo(450, 6);
    expect(reconcileGroupFundedSupplyValue(summary.totals)).toBeCloseTo(450, 9);
  });

  it("pairs cross-border world-book inputs ahead of cheaper open-market asks across TS and Rust", () => {
    const parentId = "corp-parent";
    const subId = "corp-sub";
    const rivalId = "corp-rival";
    const rootByCorpId = new Map([
      [parentId, parentId],
      [subId, parentId],
    ]);
    const membersByRootId = new Map<string, readonly string[]>([[parentId, [parentId, subId]]]);
    const members = new Map<string, FundedGroupMember>([
      [
        parentId,
        {
          id: parentId,
          rootId: parentId,
          ceoId: "ceo-parent",
          userId: "user-parent",
          operator: "player",
          vacant: false,
          stateOwned: false,
          policy: "members",
          preference: {
            rootId: parentId,
            ceoId: "ceo-parent",
            userId: "user-parent",
            enabled: true,
            effectiveTurn: 605,
            previousEnabled: false,
          },
        },
      ],
      [
        subId,
        {
          id: subId,
          rootId: parentId,
          ceoId: "npp-sub",
          operator: "npp",
          vacant: false,
          stateOwned: false,
          policy: "members",
        },
      ],
    ]);

    const plans: ProductionPlan[] = [
      {
        id: "oil-ca-ab",
        accountId: subId,
        stateId: "CA_AB",
        capacityUnits: 60,
        activeFraction: 1,
        outputMultiplier: 1,
        inputs: [],
        outputs: [
          {
            commodity: "oil",
            unitsPerOutput: 1,
            book: WORLD_BOOK,
            policy: { kind: "manual", unitPrice: 455.36 },
            referenceUnitPrice: 455.36,
            storable: true,
          },
        ],
        labourCost: 10,
        otherOperatingCost: 5,
        labourRecipientAccountId: "households",
        operatingRecipientAccountId: "households",
        inputStock: [],
        outputStock: [],
      },
      {
        id: "oil-ext",
        accountId: rivalId,
        stateId: "US_TX",
        capacityUnits: 500,
        activeFraction: 1,
        outputMultiplier: 1,
        inputs: [],
        outputs: [
          {
            commodity: "oil",
            unitsPerOutput: 1,
            book: WORLD_BOOK,
            policy: { kind: "manual", unitPrice: 442.49 },
            referenceUnitPrice: 442.49,
            storable: true,
          },
        ],
        labourCost: 10,
        otherOperatingCost: 5,
        labourRecipientAccountId: "households",
        operatingRecipientAccountId: "households",
        inputStock: [],
        outputStock: [],
      },
      {
        id: "log-at-vie",
        accountId: parentId,
        stateId: "AT_VIE",
        capacityUnits: 2,
        activeFraction: 1,
        outputMultiplier: 1,
        inputs: [{ commodity: "oil", unitsPerOutput: 1, book: WORLD_BOOK, maximumUnitPrice: 553 }],
        outputs: [
          {
            commodity: "freight",
            unitsPerOutput: 1,
            book: "country:AT",
            policy: { kind: "manual", unitPrice: 900 },
            referenceUnitPrice: 900,
            storable: false,
          },
        ],
        labourCost: 5,
        otherOperatingCost: 5,
        labourRecipientAccountId: "households",
        operatingRecipientAccountId: "households",
        inputStock: [],
        outputStock: [],
      },
      {
        id: "log-es-mad",
        accountId: parentId,
        stateId: "ES_MAD",
        capacityUnits: 12,
        activeFraction: 1,
        outputMultiplier: 1,
        inputs: [{ commodity: "oil", unitsPerOutput: 1, book: WORLD_BOOK, maximumUnitPrice: 553 }],
        outputs: [
          {
            commodity: "freight",
            unitsPerOutput: 1,
            book: "country:ES",
            policy: { kind: "manual", unitPrice: 900 },
            referenceUnitPrice: 900,
            storable: false,
          },
        ],
        labourCost: 5,
        otherOperatingCost: 5,
        labourRecipientAccountId: "households",
        operatingRecipientAccountId: "households",
        inputStock: [],
        outputStock: [],
      },
    ];
    const countryByProducer = new Map([
      ["oil-ca-ab", "CA"],
      ["oil-ext", "US"],
      ["log-at-vie", "AT"],
      ["log-es-mad", "ES"],
    ]);

    const groupPlan = buildFundedGroupSupplyReservations({
      turn: 635,
      ownSitesFirst: true,
      membersByRootId,
      rootByCorpId,
      members,
      plans,
      countryByProducer,
    });
    expect(groupPlan.reservations).toHaveLength(2);
    expect(
      groupPlan.reservations.every((r) => r.priority === 1.5 && r.useContractPrice === false)
    ).toBe(true);

    const run = (rustMode: "off" | "on") => {
      vi.stubEnv("AHD_RUST_PRODUCER_MARKET", rustMode);
      const res = advanceProducerEconomy({
        turn: 635,
        accounts: [
          { id: parentId, cash: 100_000 },
          { id: subId, cash: 100_000 },
          { id: rivalId, cash: 100_000 },
          { id: "households", cash: 500_000 },
        ],
        producers: plans,
        inputReservations: groupPlan.reservations,
        ownSitesFirst: true,
        externalOrders: [
          {
            id: "hh-freight-at",
            accountId: "households",
            commodity: "freight",
            book: "country:AT",
            units: 10,
            maximumUnitPrice: 1200,
          },
          {
            id: "hh-freight-es",
            accountId: "households",
            commodity: "freight",
            book: "country:ES",
            units: 20,
            maximumUnitPrice: 1200,
          },
        ],
      });
      const closingCash = new Map(res.accounts.map((a) => [a.id, a.cash]));
      const discountByRootId = new Map([[parentId, 0.1]]);
      const rebates = planFundedGroupSupplyRebates({
        tradeReceipt: res.tradeReceipt,
        rootByCorpId,
        members,
        discountByRootId,
        reservationMetaByOrderId: groupPlan.reservationMetaByOrderId,
        closingCash,
      });
      const summary = summarizeFundedGroupSupply({
        turn: 635,
        tradeReceipt: res.tradeReceipt,
        membersByRootId,
        rootByCorpId,
        policyByRootId: new Map([[parentId, "members"]]),
        discountByRootId,
        settledRebateByFlowKey: rebates.settledRebateByFlowKey,
        reservationMetaByOrderId: groupPlan.reservationMetaByOrderId,
        blockedLanesByRoot: groupPlan.blockedLanesByRoot,
      }).get(parentId)!;
      return { res, rebates, summary };
    };

    const ts = run("off");
    const rust = run("on");
    expect(ts.summary.totals.groupPriorityUnits).toBeCloseTo(14, 6);
    expect(ts.summary.totals.groupPriorityValueAnchor).toBeCloseTo(14 * 455.36, 6);
    expect(ts.summary.totals.groupPriorityRebateAnchor).toBeCloseTo(14 * 455.36 * 0.1, 6);
    expect(rust.summary.totals).toEqual(ts.summary.totals);
    expect(rust.summary.flows).toEqual(ts.summary.flows);
  });

  it("preserves own-site and group-priority supply under homeCountryFirst and unrelated sellOutsideFirst with exact TS/Rust parity", () => {
    const parentId = "corp-parent";
    const subId = "corp-sub";
    const rivalId = "corp-rival";

    const makeProducer = (
      id: string,
      accountId: string,
      stateId: string,
      opts: {
        capacityUnits: number;
        inputs?: ProductionPlan["inputs"];
        outputs: ProductionPlan["outputs"];
        sellOutsideFirst?: boolean;
      }
    ): ProductionPlan => ({
      id,
      accountId,
      stateId,
      capacityUnits: opts.capacityUnits,
      activeFraction: 1,
      outputMultiplier: 1,
      ...(opts.sellOutsideFirst ? { sellOutsideFirst: true } : {}),
      inputs: opts.inputs ?? [],
      outputs: opts.outputs,
      labourCost: 5,
      otherOperatingCost: 5,
      labourRecipientAccountId: "households",
      operatingRecipientAccountId: "households",
      inputStock: [],
      outputStock: [],
    });

    const plans: ProductionPlan[] = [
      // Parent produces 100 energy internally (own-site) and 50 advertising flagged sellOutsideFirst.
      makeProducer("power-parent", parentId, "TX", {
        capacityUnits: 100,
        outputs: [
          {
            commodity: "energy",
            unitsPerOutput: 1,
            book: WORLD_BOOK,
            policy: { kind: "manual", unitPrice: 10 },
            referenceUnitPrice: 10,
            storable: false,
          },
        ],
      }),
      makeProducer("media-parent", parentId, "CA", {
        capacityUnits: 50,
        sellOutsideFirst: true,
        outputs: [
          {
            commodity: "advertising",
            unitsPerOutput: 1,
            book: WORLD_BOOK,
            policy: { kind: "manual", unitPrice: 10 },
            referenceUnitPrice: 10,
            storable: false,
          },
        ],
      }),
      // Parent tech plant needs 80 energy (covered free by power-parent) + 40 software (30 from sub + 10 ext).
      makeProducer("tech-parent", parentId, "OR", {
        capacityUnits: 1,
        inputs: [
          { commodity: "energy", unitsPerOutput: 80, book: WORLD_BOOK, maximumUnitPrice: 20 },
          { commodity: "software", unitsPerOutput: 40, book: WORLD_BOOK, maximumUnitPrice: 20 },
        ],
        outputs: [
          {
            commodity: "consumer_goods",
            unitsPerOutput: 100,
            book: WORLD_BOOK,
            policy: { kind: "manual", unitPrice: 30 },
            referenceUnitPrice: 30,
            storable: true,
          },
        ],
      }),
      // NPP subsidiary produces 40 energy (triggers quantityGroup on parent's energy input!) and 30 software.
      makeProducer("power-sub", subId, "NV", {
        capacityUnits: 40,
        outputs: [
          {
            commodity: "energy",
            unitsPerOutput: 1,
            book: WORLD_BOOK,
            policy: { kind: "manual", unitPrice: 10 },
            referenceUnitPrice: 10,
            storable: false,
          },
        ],
      }),
      makeProducer("soft-sub", subId, "WA", {
        capacityUnits: 30,
        outputs: [
          {
            commodity: "software",
            unitsPerOutput: 1,
            book: WORLD_BOOK,
            policy: { kind: "manual", unitPrice: 10 },
            referenceUnitPrice: 10,
            storable: false,
          },
        ],
      }),
      // Outside US sellers + outside US consumer whose order ID sorts ahead of tech-parent in Phase 1b!
      makeProducer("power-ext", rivalId, "OH", {
        capacityUnits: 100,
        outputs: [
          {
            commodity: "energy",
            unitsPerOutput: 1,
            book: WORLD_BOOK,
            policy: { kind: "manual", unitPrice: 10 },
            referenceUnitPrice: 10,
            storable: false,
          },
        ],
      }),
      makeProducer("soft-ext", rivalId, "NY", {
        capacityUnits: 100,
        outputs: [
          {
            commodity: "software",
            unitsPerOutput: 1,
            book: WORLD_BOOK,
            policy: { kind: "manual", unitPrice: 10 },
            referenceUnitPrice: 10,
            storable: false,
          },
        ],
      }),
      makeProducer("aaa-rival-consumer", rivalId, "NY", {
        capacityUnits: 1,
        inputs: [
          { commodity: "energy", unitsPerOutput: 100, book: WORLD_BOOK, maximumUnitPrice: 20 },
          { commodity: "software", unitsPerOutput: 100, book: WORLD_BOOK, maximumUnitPrice: 20 },
        ],
        outputs: [
          {
            commodity: "consumer_goods",
            unitsPerOutput: 100,
            book: WORLD_BOOK,
            policy: { kind: "manual", unitPrice: 30 },
            referenceUnitPrice: 30,
            storable: true,
          },
        ],
      }),
    ];

    const membersByRootId = new Map<string, readonly string[]>([[parentId, [parentId, subId]]]);
    const rootByCorpId = new Map<string, string>([
      [parentId, parentId],
      [subId, parentId],
    ]);
    const members = new Map<string, FundedGroupMember>([
      [
        parentId,
        {
          id: parentId,
          rootId: parentId,
          ceoId: "ceo-parent",
          userId: "user-parent",
          operator: "player",
          vacant: false,
          stateOwned: false,
          policy: "members",
          preference: {
            rootId: parentId,
            ceoId: "ceo-parent",
            userId: "user-parent",
            enabled: true,
            effectiveTurn: 1,
            previousEnabled: true,
          },
        },
      ],
      [
        subId,
        {
          id: subId,
          rootId: parentId,
          ceoId: "npp-sub",
          operator: "npp",
          vacant: false,
          stateOwned: false,
          policy: "members",
        },
      ],
    ]);
    const countryByProducer = new Map<string, string>(plans.map((p) => [p.id, "US"]));
    const groupPlan = buildFundedGroupSupplyReservations({
      turn: 644,
      ownSitesFirst: true,
      membersByRootId,
      rootByCorpId,
      members,
      plans,
      countryByProducer,
    });

    const run = (rustMode: "off" | "on") => {
      vi.stubEnv("AHD_RUST_PRODUCER_MARKET", rustMode);
      const res = advanceProducerEconomy({
        turn: 644,
        accounts: [
          { id: parentId, cash: 100_000 },
          { id: subId, cash: 100_000 },
          { id: rivalId, cash: 100_000 },
          { id: "households", cash: 500_000 },
        ],
        producers: plans,
        inputReservations: groupPlan.reservations,
        ownSitesFirst: true,
        countryOfProducer: (id) => countryByProducer.get(id),
        externalOrders: [
          {
            id: "hh-goods",
            accountId: "households",
            commodity: "consumer_goods",
            book: WORLD_BOOK,
            units: 500,
            maximumUnitPrice: 40,
            countryId: "US",
          },
          {
            id: "hh-ads",
            accountId: "households",
            commodity: "advertising",
            book: WORLD_BOOK,
            units: 50,
            maximumUnitPrice: 20,
            countryId: "US",
          },
        ],
      });
      const summary = summarizeFundedGroupSupply({
        turn: 644,
        tradeReceipt: res.tradeReceipt,
        membersByRootId,
        rootByCorpId,
        policyByRootId: new Map([[parentId, "members"]]),
        reservationMetaByOrderId: groupPlan.reservationMetaByOrderId,
        blockedLanesByRoot: groupPlan.blockedLanesByRoot,
      }).get(parentId)!;
      return { res, summary };
    };

    const ts = run("off");
    const rust = run("on");

    // Parent must take all 80 energy FREE from its own power-parent (zero external energy bought,
    // zero own energy wasted) and all 30 software from soft-sub ahead of aaa-rival-consumer's Phase 1b.
    const parentRow = ts.summary.byMember.find((m) => m.memberId === parentId)!;
    expect(parentRow.ownTransferUnits).toBeCloseTo(80, 6);
    expect(parentRow.groupPriorityUnits).toBeCloseTo(30, 6);
    expect(parentRow.externalMarketUnits).toBeCloseTo(10, 6);

    const tsPowerParent = ts.res.producers.find((p) => p.id === "power-parent")!;
    expect(tsPowerParent.products[0].internalDeliveredUnits).toBeCloseTo(80, 6);
    const tsTechParent = ts.res.producers.find((p) => p.id === "tech-parent")!;
    expect(tsTechParent.producedUnits).toBeCloseTo(1, 6);
    // Tech parent pays only for 40 software (40 * 10 = 400), NOT 80 external energy (+800)!
    expect(tsTechParent.purchases).toBeCloseTo(400, 6);
    expect(tsTechParent.inputsConsumed).toBeCloseTo(400, 6);

    // Exact TS vs Rust binary parity across summary, accounts, and producer receipts.
    expect(rust.summary.totals).toEqual(ts.summary.totals);
    expect(rust.summary.flows).toEqual(ts.summary.flows);
    expect(rust.res.accounts).toEqual(ts.res.accounts);
    expect(rust.res.producers).toEqual(ts.res.producers);
  });

  it("attributes settled rebates and group inputs per sector with exact conservation under full and cash-capped rebates", () => {
    const parentId = "corp-parent";
    const subAId = "corp-sub-a";
    const subBId = "corp-sub-b";
    const membersByRootId = new Map([[parentId, [parentId, subAId, subBId]]]);
    const rootByCorpId = new Map([
      [parentId, parentId],
      [subAId, parentId],
      [subBId, parentId],
    ]);
    const members = new Map<string, FundedGroupMember>([
      [
        parentId,
        {
          id: parentId,
          rootId: parentId,
          operator: "player",
          ceoId: "ceo-p",
          policy: "members",
          vacant: false,
          stateOwned: false,
        },
      ],
      [
        subAId,
        {
          id: subAId,
          rootId: parentId,
          operator: "npp",
          ceoId: "ceo-a",
          policy: "members",
          vacant: false,
          stateOwned: false,
        },
      ],
      [
        subBId,
        {
          id: subBId,
          rootId: parentId,
          operator: "npp",
          ceoId: "ceo-b",
          policy: "members",
          vacant: false,
          stateOwned: false,
        },
      ],
    ]);

    const plans: ProductionPlan[] = [
      makeSteelMill("sec-parent-steel", parentId, "US_TX", 100, 10),
      makeFactory("sec-sub-a-mfg", subAId, "US_TX", 40, 20),
      makeFactory("sec-sub-b-mfg", subBId, "US_IL", 60, 20),
    ];
    const countryByProducer = new Map(plans.map((p) => [p.id, "US"]));
    const groupPlan = buildFundedGroupSupplyReservations({
      turn: 750,
      ownSitesFirst: true,
      membersByRootId,
      rootByCorpId,
      members,
      plans,
      countryByProducer,
    });

    const settled = advanceProducerEconomy({
      turn: 750,
      accounts: [
        { id: parentId, cash: 50_000 },
        { id: subAId, cash: 50_000 },
        { id: subBId, cash: 50_000 },
        { id: "households", cash: 500_000 },
      ],
      producers: plans,
      inputReservations: groupPlan.reservations,
      ownSitesFirst: true,
      externalOrders: [
        {
          id: "hh-goods",
          accountId: "households",
          commodity: "consumer_goods",
          book: WORLD_BOOK,
          units: 200,
          maximumUnitPrice: 40,
        },
      ],
    });

    // Full 100% free transfer
    const fullCash = new Map(settled.accounts.map((a) => [a.id, a.cash]));
    const full = planFundedGroupSupplyRebates({
      tradeReceipt: settled.tradeReceipt,
      rootByCorpId,
      members,
      discountByRootId: new Map([[parentId, 1]]),
      reservationMetaByOrderId: groupPlan.reservationMetaByOrderId,
      closingCash: fullCash,
    });
    const paidTotal = full.rebatePaidByProducerId.get("sec-parent-steel") ?? 0;
    const recA = full.rebateReceivedByProducerId.get("sec-sub-a-mfg") ?? 0;
    const recB = full.rebateReceivedByProducerId.get("sec-sub-b-mfg") ?? 0;
    expect(paidTotal).toBeGreaterThan(0);
    expect(recA + recB).toBeCloseTo(paidTotal, 8);
    expect(full.netDeltaByCorp.get(parentId)).toBeCloseTo(-paidTotal, 8);
    expect(full.netDeltaByCorp.get(subAId)).toBeCloseTo(recA, 8);
    expect(full.netDeltaByCorp.get(subBId)).toBeCloseTo(recB, 8);
    const inputsA = full.groupInputsByProducerId.get("sec-sub-a-mfg") ?? [];
    expect(inputsA).toHaveLength(1);
    expect(inputsA[0].commodity).toBe("steel");
    expect(inputsA[0].units).toBeCloseTo(40, 6);
    expect(inputsA[0].rebateAnchor).toBeCloseTo(recA, 8);
    expect(inputsA[0].rebateAnchor).toBeCloseTo(inputsA[0].grossAnchor, 8);

    // Cash-capped seller: rebates scale proportionally and remain conserved across sectors
    const cappedCash = new Map(settled.accounts.map((a) => [a.id, a.cash]));
    cappedCash.set(parentId, paidTotal * 0.25);
    const capped = planFundedGroupSupplyRebates({
      tradeReceipt: settled.tradeReceipt,
      rootByCorpId,
      members,
      discountByRootId: new Map([[parentId, 1]]),
      reservationMetaByOrderId: groupPlan.reservationMetaByOrderId,
      closingCash: cappedCash,
    });
    const capPaid = capped.rebatePaidByProducerId.get("sec-parent-steel") ?? 0;
    const capRecA = capped.rebateReceivedByProducerId.get("sec-sub-a-mfg") ?? 0;
    const capRecB = capped.rebateReceivedByProducerId.get("sec-sub-b-mfg") ?? 0;
    expect(capPaid).toBeCloseTo(paidTotal * 0.25, 6);
    expect(capRecA + capRecB).toBeCloseTo(capPaid, 8);
    expect(capped.netDeltaByCorp.get(parentId)).toBeCloseTo(-capPaid, 8);
    expect(capped.groupInputsByProducerId.get("sec-sub-a-mfg")?.[0].rebateAnchor).toBeCloseTo(
      capRecA,
      8
    );

    // Zero discount: priority input units still recorded, zero rebates moved
    const zeroCash = new Map(settled.accounts.map((a) => [a.id, a.cash]));
    const zero = planFundedGroupSupplyRebates({
      tradeReceipt: settled.tradeReceipt,
      rootByCorpId,
      members,
      discountByRootId: new Map([[parentId, 0]]),
      reservationMetaByOrderId: groupPlan.reservationMetaByOrderId,
      closingCash: zeroCash,
    });
    expect(zero.transfers).toHaveLength(0);
    expect(zero.rebatePaidByProducerId.size).toBe(0);
    expect(zero.rebateReceivedByProducerId.size).toBe(0);
    expect(zero.groupInputsByProducerId.get("sec-sub-a-mfg")?.[0]).toMatchObject({
      commodity: "steel",
      rebateAnchor: 0,
    });
  });
});
