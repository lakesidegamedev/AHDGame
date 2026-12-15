import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import { settleProducerMarket } from "@/lib/market/producerMarket/rules";
import { competitionGroupIds, replayCompetition } from "./competitionReplay";

it("counts a majority voter's subsidiaries and separate controlled firms once", () => {
  const owner = new ObjectId();
  const parent = new ObjectId();
  const subsidiary = new ObjectId();
  const sibling = new ObjectId();
  const independent = new ObjectId();
  const companies = [
    { _id: parent, totalShares: 100, shareholders: [{ characterId: owner, shares: 51 }] },
    { _id: subsidiary, totalShares: 100, shareholders: [{ corporationId: parent, shares: 60 }] },
    {
      _id: sibling,
      totalShares: 100,
      superShareMultiplier: 10,
      shareholders: [{ characterId: owner, shares: 20, superShares: 20 }],
    },
    { _id: independent, totalShares: 100, shareholders: [{ characterId: owner, shares: 50 }] },
  ];
  const groups = competitionGroupIds(companies);
  expect(competitionGroupIds([...companies].reverse())).toEqual(groups);
  expect(groups.get(String(subsidiary))).toEqual(groups.get(String(sibling)));
  expect(groups.get(String(sibling))).toEqual(groups.get(String(parent)));
  expect(groups.get(String(independent))).not.toEqual(groups.get(String(parent)));
});

const accounts = [
  "factory",
  "sister",
  "outside",
  JSON.stringify(["world", "households"]),
  JSON.stringify(["world", "publicBuyer"]),
  JSON.stringify(["world", "investmentBuyer"]),
];
const companies = accounts.slice(0, 3).map((id, i) => ({
  id,
  groupId: i < 2 ? "parent" : "buyer",
  activeIndustries: 1,
  paidRunningCosts: 100,
}));
const finances = ["parent", "buyer"].map((id) => ({
  id,
  eligible: true,
  priorRevenue: 100,
  typicalPayroll: 10,
  paidWages: 10,
  revenue: 100,
  earnings: 10,
  cash: 100,
}));
const receipt = settleProducerMarket({
  turn: 9,
  accounts: accounts.map((id) => ({ id, cash: 100 })),
  offers: [
    {
      id: "supply",
      accountId: "factory",
      commodity: "food",
      book: "world",
      units: 100,
      unitPrice: 2,
    },
  ],
  orders: accounts.slice(1).map((accountId, i) => ({
    id: String(i),
    accountId,
    commodity: "food",
    book: "world",
    units: 10,
    maximumUnitPrice: 2,
  })),
}).tradeReceipt;

it("measures paid outside output and keeps related, investment and unused supply out of the benefit", () => {
  const snapshot = structuredClone(receipt);
  const result = replayCompetition(receipt, companies, finances);
  expect(result.paid).toBe(100);
  expect(result.unattributed).toBeCloseTo(0);
  expect(result.related).toBe(20);
  expect(result.business).toBe(20);
  expect(result.finalSales).toBe(40);
  expect(result.inputs[0]).toMatchObject({
    outsideSales: 60,
    outsidePurchases: 0,
    specialistCosts: 30,
  });
  expect(result.inputs[1].outsidePurchases).toBe(20);
  expect(receipt).toEqual(snapshot);
});

it("compares savings on outside deliveries at the ownership group level", () => {
  const snapshot = structuredClone(companies);
  const run = (priorRevenue: number) =>
    replayCompetition(receipt, companies, [
      { ...finances[0], priorRevenue },
      { ...finances[1], priorRevenue: 1000000 - priorRevenue },
    ]).efficiency[0];
  // The specialist sold 30% of its offer outside the group. The sales cap binds.
  expect(run(50)).toEqual({ id: "parent", fullCents: 120, taperedCents: 120 });
  expect(run(50000)).toEqual({ id: "parent", fullCents: 120, taperedCents: 0 });
  expect(run(0)).toEqual({ id: "parent", fullCents: 0, taperedCents: 0 });
  expect(companies).toEqual(snapshot);
});

it("leaves a diversified firm's outside sales intact without the specialist supplement", () => {
  const result = replayCompetition(
    receipt,
    companies.map((c) => ({ ...c, activeIndustries: 2 })),
    finances
  );
  expect(result.inputs[0]).toMatchObject({ outsideSales: 60, specialistCosts: 0 });
});

it("rejects incomplete ownership instead of awarding unknown sales", () => {
  expect(() => replayCompetition(receipt, companies.slice(0, 2), finances)).toThrow(
    "Unmapped trading account"
  );
});

it("counts a paid purchase even when a historical fallback has lost its seller link", () => {
  const order = receipt.orders.find((o) => o.accountId === "outside")!;
  const fill = receipt.fills.find((f) => f.orderId === order.id)!;
  const result = replayCompetition(
    { ...receipt, fills: [...receipt.fills, { ...fill, spillBook: "missing", units: 3 }] },
    companies,
    finances
  );
  expect(result.unattributed).toBeCloseTo(6);
  expect(result.unmatchedPurchases).toBeCloseTo(6);
  expect(result.inputs[1].outsidePurchases).toBeCloseTo(26);
  expect(result.inputs[0].outsideSales).toBeCloseTo(60);
});

it("removes a circular purchase across three unrelated groups in the net comparison", () => {
  const ids = ["x", "y", "z"];
  const market = settleProducerMarket({
    turn: 7,
    accounts: ids.map((id) => ({ id, cash: 100 })),
    offers: ids.map((id) => ({
      id,
      accountId: id,
      units: 10,
      unitPrice: 2,
      commodity: "steel",
      book: "world",
    })),
    orders: ids.map((id, i) => ({
      id: "order" + id,
      accountId: id,
      supplierOfferId: ids[(i + 1) % 3],
      commodity: "steel",
      book: "world",
      units: 10,
      maximumUnitPrice: 2,
    })),
  });
  const result = replayCompetition(
    market.tradeReceipt,
    ids.map((id) => ({ ...companies[0], id, groupId: id })),
    ids.map((id) => ({ ...finances[0], id }))
  );
  expect(result.business).toBeCloseTo(60);
  expect(result.efficiency.every((r) => r.fullCents === 0)).toBe(true);
  for (const g of result.inputs) {
    expect(g.outsideSales).toBeCloseTo(20);
    expect(g.outsideSales - g.outsidePurchases).toBeCloseTo(0);
  }
});
