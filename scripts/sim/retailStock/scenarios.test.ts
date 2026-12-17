import { describe, expect, it } from "vitest";
import { clearWholesaleWithSuppliers } from "@/lib/stores/rules/stock/contracts";
import type { StoreGood } from "@/lib/stores/rules/stock/types";
import { runScenario, type ScenarioResult, type TurnRecord } from "./runScenario";
import { SCENARIOS, SCENARIO_IDS, SHOCK_START } from "./scenarios";
import { clearWholesale, type ScenarioSpec } from "./world";

const run = (id: string, patch: (s: ScenarioSpec) => ScenarioSpec = (s) => s) =>
  runScenario(patch(SCENARIOS[id]()));

const store = (r: TurnRecord, id: string) => {
  const s = r.stores.find((x) => x.storeId === id);
  if (!s) throw new Error(`no store ${id}`);
  return s;
};

const share = (r: TurnRecord, stateId: string, good: StoreGood, storeId: string) => {
  const row = r.shares.find((s) => s.stateId === stateId && s.good === good);
  return row && row.budget > 0 ? (row.byStore[storeId] ?? 0) / row.budget : 0;
};

const profitOver = (result: ScenarioResult, id: string, from: number, to: number) =>
  result.records
    .filter((r) => r.turn >= from && r.turn < to)
    .reduce((n, r) => n + store(r, id).ledger.profit, 0);

const soldOver = (result: ScenarioResult, id: string, from: number, to: number) =>
  result.records
    .filter((r) => r.turn >= from && r.turn < to)
    .reduce(
      (n, r) => n + Object.values(store(r, id).unitsSold).reduce((a, b) => a + (b ?? 0), 0),
      0
    );

describe("every scenario", () => {
  it.each(SCENARIO_IDS)("%s reconciles money and stock on every turn", (id) => {
    const result = run(id);
    expect(result.records.flatMap((r) => r.issues)).toEqual([]);
    expect(result.summary.reconciledTurns).toBe(result.records.length);
  });
});

describe("baseline", () => {
  const result = run("baseline");
  const last = result.records[result.records.length - 1];

  it("households in a state with no shop buy only what friction allows of food", () => {
    const row = last.channels.find((c) => c.stateId === "dustvale" && c.good === "food");
    expect(row?.storeSpend).toBe(0);
    expect((row?.directUnits ?? 0) / (row?.budget ?? 1)).toBeCloseTo(0.6);
  });

  it("e-commerce matters most where there are no local shops", () => {
    expect(share(last, "dustvale", "consumer_goods", "shopnet")).toBeGreaterThan(
      2 * share(last, "riverland", "consumer_goods", "shopnet")
    );
  });

  it("every store makes money in normal times", () => {
    for (const s of result.stores) expect(result.summary.cumulativeProfit[s.id]).toBeGreaterThan(0);
  });
});

describe("food shortage", () => {
  const result = run("food_shortage");
  const at = (t: number) => result.records[t];

  it("reaches the shelf over a few turns instead of overnight", () => {
    expect(store(at(SHOCK_START), "grocer").price.food).toBeCloseTo(
      store(at(SHOCK_START - 1), "grocer").price.food ?? 0
    );
    expect(at(SHOCK_START + 1).consumerPrice.food).toBeLessThan(
      at(SHOCK_START + 1).directPrice.food
    );
  });

  it("rations supply and empties the leanest shelves", () => {
    const rationed = result.records.filter((r) => r.supplyFill.food < 0.9);
    expect(rationed.length).toBeGreaterThan(5);
    expect(Math.min(...rationed.map((r) => store(r, "grocer").goodwill.food ?? 1))).toBeLessThan(
      0.95
    );
  });
});

describe("electronics shortage", () => {
  it("pays the deep-stock e-commerce store a windfall at replacement cost", () => {
    const shock = run("electronics_shortage");
    const calm = run("baseline");
    const window = [SHOCK_START, SHOCK_START + 12] as const;
    expect(profitOver(shock, "shopnet", ...window)).toBeGreaterThan(
      1.3 * profitOver(calm, "shopnet", ...window)
    );
  });
});

describe("consumer goods glut", () => {
  const result = run("consumer_glut");
  const before = (id: string) => profitOver(result, id, SHOCK_START - 8, SHOCK_START);
  const after = (id: string) => profitOver(result, id, SHOCK_START, SHOCK_START + 8);

  it("hurts deep-stock formats far more than lean local shops", () => {
    expect(after("quickship")).toBeLessThan(0);
    expect(after("quickship") - before("quickship")).toBeLessThan(
      after("grocer") - before("grocer")
    );
  });

  it("gives households more consumer goods", () => {
    const units = (r: TurnRecord) => r.householdUnits.riverland.consumer_goods;
    expect(units(result.records[SHOCK_START + 6])).toBeGreaterThan(
      units(result.records[SHOCK_START - 1])
    );
  });
});

describe("local shock", () => {
  it("lets e-commerce serve a state whose shops were destroyed", () => {
    const result = run("local_shock");
    const shopnet = (t: number) =>
      share(result.records[t], "hillshire", "consumer_goods", "shopnet");
    const hill = (t: number) =>
      share(result.records[t], "hillshire", "consumer_goods", "hillshops");
    expect(shopnet(SHOCK_START + 8)).toBeGreaterThan(1.35 * shopnet(SHOCK_START - 1));
    expect(shopnet(SHOCK_START + 8)).toBeGreaterThan(hill(SHOCK_START + 8));
  });
});

describe("supply-chain crunch", () => {
  it("cuts e-commerce sales far more than local shop sales", () => {
    const result = run("ecommerce_crunch");
    const drop = (id: string) =>
      soldOver(result, id, SHOCK_START + 2, SHOCK_START + 10) /
      soldOver(result, id, SHOCK_START - 8, SHOCK_START);
    expect(drop("shopnet")).toBeLessThan(drop("grocer") - 0.2);
  });
});

describe("loss leader", () => {
  it("draws shoppers into the store and raises profit when paired with cross-sell markups", () => {
    const withLeader = run("loss_leader");
    const without = run("loss_leader", (s) => ({
      ...s,
      stores: s.stores.map((x) => ({ ...x, lossLeader: undefined })),
    }));
    const t = withLeader.records.length - 1;
    for (const good of ["consumer_goods", "electronics"] as const)
      expect(share(withLeader.records[t], "riverland", good, "megamart")).toBeGreaterThan(
        share(without.records[t], "riverland", good, "megamart") + 0.05
      );
    expect(profitOver(withLeader, "megamart", SHOCK_START, 60)).toBeGreaterThan(
      profitOver(without, "megamart", SHOCK_START, 60)
    );
  });

  it("rejects tiny bait-and-switch promos and punishes overdone or food-only loss leaders", () => {
    const without = run("loss_leader", (s) => ({
      ...s,
      stores: s.stores.map((x) => ({ ...x, lossLeader: undefined })),
    }));
    const bait = run("loss_leader", (s) => ({
      ...s,
      stores: s.stores.map((x) =>
        x.id === "megamart"
          ? {
              ...x,
              lossLeader: {
                good: "food",
                markup: -0.5,
                fromTurn: SHOCK_START,
                featuredShare: 0.005,
              },
            }
          : x
      ),
    }));
    const overdone = run("loss_leader", (s) => ({
      ...s,
      stores: s.stores.map((x) =>
        x.id === "megamart"
          ? {
              ...x,
              lossLeader: {
                good: "food",
                markup: -0.45,
                fromTurn: SHOCK_START,
                featuredShare: 0.25,
              },
            }
          : x
      ),
    }));
    expect(profitOver(bait, "megamart", SHOCK_START, 60)).toBeLessThan(
      profitOver(without, "megamart", SHOCK_START, 60)
    );
    expect(profitOver(overdone, "megamart", SHOCK_START, 60)).toBeLessThan(
      profitOver(without, "megamart", SHOCK_START, 60) * 0.5
    );
  });
});

describe("loyalty", () => {
  const recoveredBy = (result: ScenarioResult) => {
    const before = share(result.records[SHOCK_START - 1], "riverland", "food", "megamart");
    const restocked = SHOCK_START + 6;
    return [1, 3].map(
      (k) => share(result.records[restocked + k], "riverland", "food", "megamart") / before
    );
  };

  it("brings shoppers back over a few turns after a stock-out", () => {
    const res = run("loyalty");
    const [soon, later] = recoveredBy(res);
    expect(store(res.records[SHOCK_START + 7], "megamart").goodwill.food ?? 1).toBeLessThan(0.8);
    expect(soon).toBeLessThan(0.98);
    expect(later).toBeGreaterThan(soon);
  });

  it("brings them straight back when households have no memory", () => {
    const [soonWith] = recoveredBy(run("loyalty"));
    const [soonWithout] = recoveredBy(
      run("loyalty", (s) => ({ ...s, params: { loyalty: false } }))
    );
    expect(soonWithout).toBeGreaterThan(soonWith);
  });
});

describe("vertical integration", () => {
  it("keeps a producer-owned store stocked and more profitable through a severe drought", () => {
    const integrated = run("vertical_integration");
    const plain = run("vertical_integration", (s) => ({ ...s, captiveSupply: undefined }));
    const window = integrated.records.filter(
      (r) => r.turn >= SHOCK_START && r.turn < SHOCK_START + 14
    );
    for (const r of window) {
      const m = store(r, "megamart");
      const g = store(r, "grocer");
      const fill = (s: typeof m) =>
        (s.restockFilled.food ?? 0) / Math.max(1e-9, s.restockOrdered.food ?? 0);
      expect(fill(m)).toBeGreaterThan(0.95);
      if (r.supplyFill.food < 0.9) expect(fill(g)).toBeLessThan(0.9);
    }
    const mid = SHOCK_START + 8;
    expect(share(integrated.records[mid], "riverland", "food", "megamart")).toBeGreaterThan(
      share(plain.records[mid], "riverland", "food", "megamart")
    );
    expect(integrated.summary.cumulativeProfit.megamart).toBeGreaterThan(
      plain.summary.cumulativeProfit.megamart
    );
  });
});

describe("cornering", () => {
  it("loses money hoarding a perishable good", () => {
    expect(run("cornering").summary.cumulativeProfit.hoarder).toBeLessThan(0);
  });
});

describe("NPP pricing", () => {
  it("settles below the direct-buying ceiling and keeps every store profitable", () => {
    const result = run("npp_pricing");
    const last = result.records[result.records.length - 1];
    for (const s of last.stores) expect(s.blanketMarkup).toBeLessThanOrEqual(0.4 / 0.6 + 1e-9);
    for (const s of result.stores) expect(result.summary.cumulativeProfit[s.id]).toBeGreaterThan(0);
  });
});

describe("e-commerce boom & logistics surge", () => {
  const result = run("ecommerce_logistics_boom");

  it("more than doubles retail freight demand, spikes freight prices, and drives logistics expansion", () => {
    const before = result.records[SHOCK_START - 2];
    const peak = result.records[SHOCK_START + 8];
    const settled = result.records[result.records.length - 1];
    expect(peak.freight.totalUnits).toBeGreaterThan(before.freight.totalUnits * 2.2);
    expect(peak.freight.ecommerceFormatsUnits).toBeGreaterThan(
      peak.freight.localFormatsUnits * 3.5
    );
    expect(result.summary.peakFreightPrice).toBeGreaterThan(1.4);
    expect(peak.logistics?.logisticsRevenue ?? 0).toBeGreaterThan(
      (before.logistics?.logisticsRevenue ?? 0) * 1.6
    );
    expect(settled.logistics?.supplyUnits ?? 0).toBeGreaterThan(
      (before.logistics?.supplyUnits ?? 0) * 1.25
    );
    expect(store(peak, "primebox").ledger.profit).toBeLessThan(0);
    expect(store(settled, "primebox").ledger.profit).toBeGreaterThan(20);
  });

  it("scales initial inventory to turn-0 starting capacity rather than full later capacity", () => {
    const t0 = result.records[0];
    const primebox = store(t0, "primebox");
    const openingUnits = Object.values(primebox.ledger.openingUnits).reduce(
      (n, u) => n + (u ?? 0),
      0
    );
    // 1600 capacity * 0.08 turn-0 factor * 1.28 throughput * 6 shelfTurns = 983.04 max units.
    expect(openingUnits).toBeLessThanOrEqual(983.04 + 1e-6);
  });
});

describe("phase-in (48-96 turn rollout)", () => {
  const phased = run("phase_in");
  const coldFlip = run("phase_in", (s) => ({
    ...s,
    transition: { startTurn: 4, durationTurns: 1, legacyMarkup: 0.4 },
  }));

  it("avoids the wholesale buying spike and rationing of a 1-turn cold flip", () => {
    const minFill = (r: ScenarioResult) =>
      Math.min(
        ...r.records.map((x) =>
          Math.min(x.supplyFill.food, x.supplyFill.consumer_goods, x.supplyFill.electronics)
        )
      );
    expect(minFill(phased)).toBe(1);
    expect(minFill(coldFlip)).toBeLessThan(0.85);
    expect(phased.summary.peakRestockOrder).toBeLessThan(coldFlip.summary.peakRestockOrder * 0.8);
  });

  it("rewards adapting incumbents, penalizes stubborn overbuilders, and leaves households better off", () => {
    const start = phased.records[0];
    const end = phased.records[phased.records.length - 1];
    expect(store(end, "titan").ledger.profit).toBeGreaterThan(100);
    expect(store(end, "dinomart").ledger.profit).toBeLessThan(-50);
    expect(store(end, "grocer").ledger.profit).toBeGreaterThan(0);
    expect(end.householdUnits.riverland.food).toBeGreaterThan(
      start.householdUnits.riverland.food * 1.04
    );
  });

  it("distinguishes unconstrained financing from cash-and-credit-constrained phase-in", () => {
    expect(phased.summary.financingConstrained).toBe(false);
    expect(phased.summary.peakCashShortfallByOwner["owner-shopnet"] ?? 0).toBeGreaterThan(1000);
    expect(coldFlip.summary.peakCashShortfallByOwner["owner-dino"] ?? 0).toBeGreaterThan(2000);

    const creditLimit = 400;
    const constrained = run("phase_in", (s) => ({
      ...s,
      financing: {
        openingCashByOwner: {
          "owner-titan": 150,
          "owner-grocer": 100,
          "owner-dino": 150,
          "owner-hilllean": 100,
          "owner-shopnet": 150,
        },
        creditLimitByOwner: {
          "owner-titan": creditLimit,
          "owner-grocer": creditLimit,
          "owner-dino": creditLimit,
          "owner-hilllean": creditLimit,
          "owner-shopnet": creditLimit,
        },
      },
    }));
    expect(constrained.summary.financingConstrained).toBe(true);
    expect(constrained.records.flatMap((r) => r.issues)).toEqual([]);
    for (const r of constrained.records) {
      for (const cash of Object.values(r.cashByOwner)) {
        expect(cash).toBeGreaterThanOrEqual(-creditLimit - 1e-4);
      }
    }
    expect(constrained.summary.totalMissedRestockByStore.shopnet ?? 0).toBeGreaterThan(0);
  });

  it("books zero delivered freight and zero loss during grace window when legacy supply is zero", () => {
    const zeroSupply = run("phase_in", (s) => ({
      ...s,
      turns: 6,
      supplyFactor: () => ({ food: 0, consumer_goods: 0, electronics: 0 }),
    }));
    const t0 = zeroSupply.records[0];
    expect(zeroSupply.records.flatMap((r) => r.issues)).toEqual([]);
    expect(t0.requestedFreight.totalUnits).toBeGreaterThan(0);
    expect(t0.freight.totalUnits).toBeCloseTo(0, 6);
    for (const st of t0.stores) {
      expect(st.ledger.variableRunningCost).toBeCloseTo(0, 6);
      expect(st.ledger.profit).toBeCloseTo(0, 6);
    }
  });
});

describe("specialist vs generalist", () => {
  const result = run("specialist_vs_generalist");
  const last = result.records[result.records.length - 1];

  it("lets specialists earn higher markup and profit per unit while generalists win on volume", () => {
    const wf = store(last, "wholefoods");
    const wm = store(last, "walmart");
    const sold = (s: typeof wf) => Object.values(s.unitsSold).reduce((a, b) => a + (b ?? 0), 0);
    expect(wf.blanketMarkup).toBeGreaterThan(wm.blanketMarkup + 0.08);
    expect(wf.ledger.profit / sold(wf)).toBeGreaterThan((wm.ledger.profit / sold(wm)) * 2);
    expect(sold(wm)).toBeGreaterThan(sold(wf) * 4);
    expect(result.summary.cumulativeProfit.wholefoods).toBeGreaterThan(1500);
    expect(result.summary.cumulativeProfit.walmart).toBeGreaterThan(3000);
  });
});

describe("conglomerate vs focused specialists and subsidiaries", () => {
  const result = run("conglomerate_vs_specialist");

  it("charges the same retail bills for two and ten industries while preserving the specialist credit", () => {
    const pair = run("conglomerate_vs_specialist", (s) => ({
      ...s,
      stores: s.stores.map((shop) =>
        shop.id === "omnicorp" ? { ...shop, ownerDistinctSectorTypes: 2 } : shop
      ),
    }));
    expect(result.summary.cumulativeProfit.omnicorp).toBeGreaterThan(0);
    expect(result.summary.cumulativeProfit.omnicorp).toBeCloseTo(
      pair.summary.cumulativeProfit.omnicorp,
      8
    );
    for (const record of result.records) {
      expect(store(record, "omnicorp").ledger.scopeAdjustment).toBe(0);
      expect(store(record, "subretail").ledger.scopeAdjustment).toBe(0);
      expect(store(record, "puregrocer").ledger.scopeAdjustment).toBeLessThan(0);
    }
  });
});

describe("supply contracts in a glut", () => {
  const result = run("supply_contracts_glut");

  it("lifts the contracted factory's sell-through and profit while squeezing uncontracted rivals and helping the retailer", () => {
    const before = result.records[SHOCK_START - 2];
    const after = result.records[SHOCK_START + 12];
    const sup = (r: TurnRecord, id: string) => r.suppliers?.find((x) => x.supplierId === id);
    expect(sup(before, "apex_goods")?.sellThrough).toBeCloseTo(
      sup(before, "rival_goods")?.sellThrough ?? 0
    );
    expect(sup(after, "apex_goods")?.sellThrough ?? 0).toBeGreaterThan(
      (sup(after, "rival_goods")?.sellThrough ?? 0) + 0.12
    );
    expect(sup(after, "apex_goods")?.profit ?? 0).toBeGreaterThan(
      (sup(before, "apex_goods")?.profit ?? 0) * 1.5
    );
    expect(sup(after, "rival_goods")?.profit ?? 0).toBeLessThan(
      (sup(before, "rival_goods")?.profit ?? 0) * 0.4
    );
    expect(store(after, "megamart").price.consumer_goods ?? 2).toBeLessThan(
      store(before, "megamart").price.consumer_goods ?? 0
    );
  });

  it("conserves counterparty cash and units when supplier asks differ from wholesale reference prices", () => {
    const skewedAsks = run("supply_contracts_glut", (s) => ({
      ...s,
      turns: 20,
      suppliers: (t) =>
        (s.suppliers?.(t) ?? []).map((sup) =>
          sup.id === "apex_goods"
            ? { ...sup, askPrice: 2 }
            : sup.id === "rival_goods"
              ? { ...sup, askPrice: 0.5 }
              : sup
        ),
    }));
    expect(skewedAsks.records.flatMap((r) => r.issues)).toEqual([]);
  });

  it("reports separate direct and retail fill rates and splits open-pool shortages pro rata matching clearWholesale", () => {
    const orders = [
      {
        storeId: "s1",
        ownerId: "o1",
        good: "consumer_goods" as const,
        units: 100,
        bidCeiling: 1.5,
      },
    ];
    const unnamed = clearWholesale({
      good: "consumer_goods",
      price: 1,
      supplyUnits: 100,
      directUnits: { "a|consumer_goods": 100 },
      orders,
      captive: new Map(),
      blocked: () => false,
    });
    const named = clearWholesaleWithSuppliers({
      good: "consumer_goods",
      marketPrice: 1,
      suppliers: [
        {
          id: "f1",
          name: "Factory",
          good: "consumer_goods",
          outputUnits: 100,
          askPrice: 1,
          unitCost: 0.6,
          sellToRetailPool: true,
        },
      ],
      contracts: [],
      directSpendWanted: { "a|consumer_goods": 100 },
      orders,
    });
    expect(named.directFillRate).toBeCloseTo(unnamed.directFillRate, 6);
    expect(named.retailFillRate).toBeCloseTo(unnamed.retailFillRate, 6);

    const shortage = run("supply_contracts_glut", (s) => ({
      ...s,
      turns: 16,
      contracts: () => [],
      suppliers: (t) =>
        (s.suppliers?.(t) ?? []).map((sup) => ({
          ...sup,
          outputUnits: 120,
          sellToRetailPool: true,
        })),
    }));
    expect(shortage.records.flatMap((r) => r.issues)).toEqual([]);
    const mid = shortage.records[8];
    expect(mid.directSupplyFill.consumer_goods).toBeLessThan(0.95);
    expect(mid.retailSupplyFill.consumer_goods).toBeLessThan(0.95);
    expect(mid.directSupplyFill.consumer_goods).toBeCloseTo(mid.retailSupplyFill.consumer_goods, 3);
  });
});

describe("Wyoming Boutique vs National E-Commerce", () => {
  const result = run("wyoming_boutique_vs_ecom");
  const last = result.records[result.records.length - 1];

  it("lets Boutique A keep a profitable local food base while E-Commerce B wins on scale and contracts", () => {
    expect(share(last, "wy", "food", "boutique_wy")).toBeGreaterThan(0.5);
    expect(store(last, "boutique_wy").ledger.profit).toBeGreaterThan(30);
    expect(share(last, "wy", "consumer_goods", "ecom_b")).toBeGreaterThan(0.72);
    expect(store(last, "ecom_b").ledger.profit).toBeGreaterThan(
      store(last, "boutique_wy").ledger.profit * 3
    );
  });
});

describe("Aldi national chain vs Boutique and E-Commerce", () => {
  const result = run("aldi_national_chain");
  const last = result.records[result.records.length - 1];

  it("lets a lean multi-state food chain beat both local boutique pricing and e-commerce food while conceding non-food", () => {
    expect(share(last, "wy", "food", "aldi_wy")).toBeGreaterThan(0.6);
    expect(share(last, "wy", "food", "boutique_wy")).toBeGreaterThan(0.12);
    expect(store(last, "boutique_wy").ledger.profit).toBeGreaterThan(0);
    expect(store(last, "aldi_wy").ledger.profit).toBeGreaterThan(
      store(last, "boutique_wy").ledger.profit * 2
    );
    expect(share(last, "wy", "consumer_goods", "ecom_b")).toBeGreaterThan(0.8);
    expect(store(last, "ecom_b").ledger.profit).toBeGreaterThan(50);
  });
});
