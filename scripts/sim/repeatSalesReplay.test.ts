import { competitionPreferences } from "./rules/competitionTrial";
import { expect, it } from "vitest";
import { replayOperatingResults, replaySellerOrders } from "./repeatSalesReplay";

const site = { site: "factory", company: "owner", offered: 10, produced: 4, internal: 2, price: 2 };

it("reserves own use before each order, carries unsold stock once and respects the new budget", () => {
  const turns = replaySellerOrders({
    commodity: "food",
    suppliers: [site],
    orders: [
      { units: 8, budget: 6 },
      { units: 10, budget: 40 },
    ],
  });
  expect(turns[0].spent).toBe(6);
  expect(turns[0].outcomes[0]).toMatchObject({ sold: 3, revenue: 6, carried: 4.8 });
  expect(turns[1].outcomes[0].sold).toBeCloseTo(6.8);
  expect(turns[1].spent).toBeCloseTo(13.6);
  expect(turns[1].outcomes[0].carried).toBe(0);
});

it("expires services, reports shortages and never sells a reservation", () => {
  const turns = replaySellerOrders({
    commodity: "construction_services",
    suppliers: [{ ...site, internal: 5 }],
    orders: [
      { units: 0, budget: 0 },
      { units: 20, budget: 40 },
    ],
  });
  expect(turns.map((t) => t.spent)).toEqual([0, 0]);
  expect(turns[0].outcomes[0].carried).toBe(0);
  expect(turns[1].outcomes[0].internalShortfall).toBe(1);
});

it("keeps a small seller competitive when it breaks a higher price tie", () => {
  const run = (price: number) =>
    replaySellerOrders({
      commodity: "construction_services",
      suppliers: [
        {
          ...site,
          site: "giant",
          company: "G",
          offered: 100000,
          produced: 100000,
          internal: 0,
          price: 1.98,
        },
        { ...site, site: "peer", company: "P", offered: 6, produced: 6, internal: 0 },
        { ...site, offered: 6, produced: 6, internal: 0, price },
      ],
      orders: Array.from({ length: 12 }, () => ({ units: 50000, budget: 100000 })),
    });
  const tied = run(2);
  const cut = run(1.99);
  for (const [i, t] of cut.entries()) {
    expect(t.outcomes[2].sold).toBeGreaterThan(tied[i].outcomes[2].sold);
    expect(t.outcomes[1].sold).toBe(0);
    expect(t.outcomes.reduce((s, x) => s + x.sold, 0)).toBeCloseTo(50000, 7);
    expect(t.outcomes.reduce((s, x) => s + x.revenue, 0)).toBeCloseTo(t.spent, 7);
  }
});

it("can test earlier saturation without giving a subsidiary a new allowance", () => {
  const firms = new Map([
    ["plant", "owner"],
    ["subsidiary", "owner"],
    ["mid", "separate"],
    ["other", "second"],
  ]);
  const shares = new Map([
    ["owner", 0.01],
    ["second", 0.0075],
    ["separate", 0.004],
  ]);
  const weights = competitionPreferences(firms, shares, {}, 0.1, "reduceLarge", 0.01);
  expect(weights.plant).toBeCloseTo(1 / 1.1);
  expect(weights.subsidiary).toBe(weights.plant);
  expect(weights.other).toBeCloseTo(1 / 1.05);
  expect(weights.mid).toBeUndefined();
  expect(() => competitionPreferences(firms, shares, {}, 0.1, "reduceLarge", 0.005)).toThrow();
});

it("replaces two joint products without charging their plant twice or losing other revenue", () => {
  const orders = [
    { units: 5, budget: 20 },
    { units: 5, budget: 20 },
  ];
  const suppliers = [{ ...site, internal: 0, produced: 10 }];
  const markets = (["food", "steel"] as const).map((commodity) => ({
    priorSales: new Map([[site.site, 8]]),
    rounds: replaySellerOrders({ commodity, suppliers, orders }),
  }));
  const statement = { site: site.site, group: "owner", revenue: 19, profit: -3 };
  // Two sales of 10 plus 3 of unrelated revenue, less 22 of costs each round.
  expect(replayOperatingResults([statement], markets).get("owner")).toEqual({
    revenue: 46,
    profit: 2,
  });
  expect(() => replayOperatingResults([statement, statement], markets)).toThrow();
  expect(() => replayOperatingResults([], markets)).toThrow();
});

it("keeps stock during a route closure and applies changed price, production and access each round", () => {
  const r = replaySellerOrders({
    commodity: "food",
    suppliers: [site],
    orders: [
      { units: 10, budget: 20, changes: new Map([["factory", { reachable: false }]]) },
      { units: 10, budget: 15, changes: new Map([["factory", { produced: 1, price: 3 }]]) },
      { units: 10, budget: 20 },
    ],
  });
  expect(r[0].spent).toBe(0);
  expect(r[0].outcomes[0].carried).toBeCloseTo(7.68);
  expect(r[1].outcomes[0].sold).toBeCloseTo(5);
  expect(r[1].spent).toBeCloseTo(15);
  expect(r[2].outcomes[0].sold).toBeCloseTo(1.68 * 0.96 + 2);
});

it("admits a new company when it starts production without requiring a previous sale", () => {
  const r = replaySellerOrders({
    commodity: "steel",
    suppliers: [{ ...site, offered: 0, internal: 0, produced: 0 }],
    orders: [
      { units: 10, budget: 20 },
      { units: 10, budget: 20, changes: new Map([["factory", { produced: 3 }]]) },
    ],
  });
  expect(r.map((t) => t.spent)).toEqual([0, 6]);
});
