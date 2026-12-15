import {
  treasuryPublicFundingMoves,
  treasuryPublicReturnMoves,
} from "@/lib/market/producerMarket/liveFundingRules";
import { describe, expect, it } from "vitest";
import { producerMoveLedgerLegs } from "@/lib/market/producerMarket/liveFundingRules";
import { applySettlementClose, type EconomyResult } from "@/lib/market/producerMarket/settlement";
import type { ProducerTradeReceipt } from "@/lib/market/producerMarket/rules";
import { importTariffKey } from "@/lib/market/producerMarket/tariffRules";
import { NO_AUTOMATION_POLICY } from "@/lib/automationPolicy/rules";
import type { CorporateSector } from "@/lib/db/types";
import { ObjectId } from "mongodb";
import {
  collectionsAtClose,
  plantLevies,
  tariffCollectorScopes,
  tariffImporters,
  tariffsAtClose,
  tariffSweepMoves,
} from "./fundedTariffs";

// One US buyer took 10 French iron at 2 and 5 US iron at 2; the US charges 50%
// on French iron.
const receipt: ProducerTradeReceipt = {
  turn: 9,
  offers: [
    {
      id: "fr-iron",
      accountId: "fr",
      commodity: "iron",
      book: "world",
      units: 10,
      unitPrice: 2,
      countryId: "FR",
    },
    {
      id: "us-iron",
      accountId: "mine",
      commodity: "iron",
      book: "world",
      units: 5,
      unitPrice: 2,
      countryId: "US",
    },
  ],
  orders: [
    {
      id: "o",
      accountId: "buyer",
      commodity: "iron",
      book: "world",
      units: 15,
      maximumUnitPrice: 3,
      countryId: "US",
    },
  ],
  fills: [{ orderId: "o", kind: "sale", unitPrice: 2, units: 15, buyerCountry: "US" }],
  tradeCount: 2,
};
const table = { [importTariffKey("iron", "FR", "US")]: 0.5 };
const market = {
  accounts: [
    { id: "buyer", cash: 100 },
    { id: "fr", cash: 20 },
    { id: "mine", cash: 10 },
    { id: "tariff-US", cash: 0 },
  ],
  tradeReceipt: receipt,
} as unknown as EconomyResult;

describe("funded tariffs on the turn", () => {
  it("opens one tariff account per importer with a currency", () => {
    expect(tariffImporters(undefined)).toEqual([]);
    expect(tariffImporters(table)).toEqual(["US"]);
    expect(tariffCollectorScopes(table, (c) => (c === "US" ? "USD" : undefined))).toEqual([
      { kind: "tariffCollector", countryId: "US", currency: "USD" },
    ]);
    expect(tariffCollectorScopes(table, () => undefined)).toEqual([]);
  });

  it("settles the tariff with the market and leaves the books balanced", () => {
    const closingCash = new Map(market.accounts.map((a) => [a.id, a.cash]));
    const close = tariffsAtClose({
      market,
      table,
      collectorOf: (c) => (c === "US" ? "tariff-US" : null),
      closingCash,
    });
    expect(close.transfers).toEqual([
      {
        reason: "import_tariff",
        fromAccountId: "buyer",
        toAccountId: "tariff-US",
        amountAnchor: 10,
      },
    ]);
    expect(closingCash.get("buyer")).toBe(90);
    expect(close.meta).toEqual({ collectedByImporter: { US: 10 }, paid: 10, shortfall: 0 });
    const settled = applySettlementClose(
      market,
      { transfers: close.transfers },
      new Set(market.accounts.map((a) => a.id))
    );
    const cash = new Map(settled.accounts.map((a) => [a.id, a.cash]));
    expect(cash.get("buyer")).toBe(90);
    expect(cash.get("tariff-US")).toBe(10);
    const sum = (rows: readonly { cash: number }[]) => rows.reduce((n, r) => n + r.cash, 0);
    expect(sum(settled.accounts)).toBe(sum(market.accounts));
  });

  it("sweeps each tariff account into Treasury cash, or out where there is no budget", () => {
    const moves = tariffSweepMoves({
      worldEpoch: "w",
      turn: 9,
      collectors: [
        { countryId: "US", walletId: "tariff-US", currency: "USD" },
        { countryId: "FR", walletId: "tariff-FR", currency: "EUR" },
        { countryId: "JP", walletId: "tariff-JP", currency: "JPY" },
      ],
      heldLocal: new Map([
        ["tariff-US", 10],
        ["tariff-FR", 4.5],
      ]),
      budgetIdOf: (c) => (c === "US" ? "federal" : null),
      rateOf: (c) => (c === "EUR" ? 0.9 : 1),
    });
    expect(moves.map((m) => [m.key, m.kind])).toEqual([
      ["producer-tariff-treasury:w:9:US", "producer_tariff_treasury"],
      ["producer-tariff-return:w:9:FR", "producer_tariff_return"],
    ]);
    expect(moves[0].legs[1]).toMatchObject({
      kind: "credit",
      collection: "federalBudget",
      filter: { _id: "federal" },
      path: "treasuryCashLocal",
      amount: 10,
    });
    expect(moves[1].legs[1]).toMatchObject({ kind: "burn", amount: 4.5 });
    for (const move of moves) {
      const legs = producerMoveLedgerLegs(move)!;
      expect(legs).not.toBeNull();
      expect(legs.reduce((n, leg) => n + leg.anchorAmount, 0)).toBeCloseTo(0, 12);
    }
  });

  it("opens a collection account for a country that only levies", () => {
    expect(
      tariffCollectorScopes(
        undefined,
        () => "USD",
        new Map([["p", { countryId: "US", penalty: 0.1 }]])
      )
    ).toEqual([{ kind: "tariffCollector", countryId: "US", currency: "USD" }]);
  });

  it("collects the automation levy from the company into the treasury with the books balanced", () => {
    // The buyer's input purchase of 30 settled above; its plant owes a 10% levy on it.
    const inputMarket = {
      accounts: market.accounts,
      tradeReceipt: {
        ...receipt,
        orders: [{ ...receipt.orders[0], id: JSON.stringify(["plant-1", "input", "iron"]) }],
        fills: [
          {
            orderId: JSON.stringify(["plant-1", "input", "iron"]),
            kind: "sale",
            unitPrice: 2,
            units: 15,
            buyerCountry: "US",
          },
        ],
      },
    } as unknown as EconomyResult;
    const closingCash = new Map(inputMarket.accounts.map((a) => [a.id, a.cash]));
    const close = collectionsAtClose({
      market: inputMarket,
      table: undefined,
      levyByPlant: new Map([["plant-1", { countryId: "US", penalty: 0.1 }]]),
      collectors: new Map([["US", "tariff-US"]]),
      closingCash,
    });
    expect(close!.transfers).toEqual([
      {
        reason: "automation_levy",
        fromAccountId: "buyer",
        toAccountId: "tariff-US",
        amountAnchor: 3,
      },
    ]);
    expect(close!.meta.automationLevy).toEqual({
      collectedByCountry: { US: 3 },
      paid: 3,
      shortfall: 0,
    });
    const settled = applySettlementClose(
      inputMarket,
      { transfers: close!.transfers },
      new Set(inputMarket.accounts.map((a) => a.id))
    );
    const sum = (rows: readonly { cash: number }[]) => rows.reduce((n, r) => n + r.cash, 0);
    expect(sum(settled.accounts)).toBe(sum(inputMarket.accounts));
    const moves = tariffSweepMoves({
      worldEpoch: "w",
      turn: 9,
      collectors: [{ countryId: "US", walletId: "tariff-US", currency: "USD" }],
      heldLocal: new Map([["tariff-US", 3]]),
      budgetIdOf: () => "federal",
      rateOf: () => 1,
      levyAnchorByCountry: new Map([["US", 3]]),
    });
    expect(moves.map((m) => [m.key, m.kind])).toEqual([
      ["producer-automation-levy-treasury:w:9:US", "producer_automation_levy_treasury"],
    ]);
    const legs = producerMoveLedgerLegs(moves[0])!;
    expect(legs.reduce((n, leg) => n + leg.anchorAmount, 0)).toBeCloseTo(0, 12);
  });

  it("splits one collection account into a tariff move and a levy move that add up to its cash", () => {
    const moves = tariffSweepMoves({
      worldEpoch: "w",
      turn: 9,
      collectors: [
        { countryId: "US", walletId: "tariff-US", currency: "USD" },
        { countryId: "FR", walletId: "tariff-FR", currency: "EUR" },
      ],
      heldLocal: new Map([
        ["tariff-US", 10],
        ["tariff-FR", 9],
      ]),
      budgetIdOf: (c) => (c === "US" ? "federal" : null),
      rateOf: (c) => (c === "EUR" ? 0.9 : 1),
      levyAnchorByCountry: { US: 4, FR: 100 },
    });
    expect(moves.map((m) => [m.kind, m.legs[0].amount])).toEqual([
      ["producer_tariff_treasury", 6],
      ["producer_automation_levy_treasury", 4],
      ["producer_automation_levy_return", 9],
    ]);
    for (const move of moves) {
      const legs = producerMoveLedgerLegs(move)!;
      expect(legs.reduce((n, leg) => n + leg.anchorAmount, 0)).toBeCloseTo(0, 12);
    }
  });

  it("books no levy move when no levy was collected", () => {
    const moves = tariffSweepMoves({
      worldEpoch: "w",
      turn: 9,
      collectors: [{ countryId: "US", walletId: "tariff-US", currency: "USD" }],
      heldLocal: new Map([["tariff-US", 5]]),
      budgetIdOf: () => "federal",
      rateOf: () => 1,
    });
    expect(moves.map((m) => m.kind)).toEqual(["producer_tariff_treasury"]);
  });
});

describe("automation levy by plant", () => {
  const sectorId = new ObjectId();
  const sector = {
    _id: sectorId,
    countryId: "US",
    strategyId: "humanoid_robotics",
    transitionFromStrategyId: "standard",
    transitionStartTurn: 200,
  } as unknown as CorporateSector;
  const lookups = {
    sectorsByCorp: new Map([["corp", [sector]]]),
    automationPolicyByCountry: new Map([["US", { ...NO_AUTOMATION_POLICY, automationTax: 4 }]]),
  };
  const planSector = new Map([["plan", sectorId.toHexString()]]);

  it("charges nothing while the automated method is still being built", () => {
    expect(plantLevies(planSector, lookups, 150).size).toBe(0);
  });

  it("charges the levy once the automated method is running", () => {
    expect(plantLevies(planSector, lookups, 200).get("plan")?.penalty).toBeGreaterThan(0);
  });
});

it("uses the same world treasury for public orders, refunds, tariffs and levies", () => {
  const resetTarget = {
    countryId: "US",
    worldId: "w",
    filter: { _id: "US", worldId: "w" },
    collection: "resetNationalTreasuries",
    path: "cash",
    isResetTreasury: true,
    cashLocal: 200,
  } as const;
  const row = {
    countryId: "US",
    budgetId: "federal",
    walletId: "public",
    currencyCode: "USD",
    localPerAnchor: 1,
    amountLocal: 50,
    resetTarget,
  };
  const funding = treasuryPublicFundingMoves("w", 5, [row])[0]!;
  const returns = treasuryPublicReturnMoves("w", 5, [row])[0]!;
  const sweeps = tariffSweepMoves({
    worldEpoch: "w",
    turn: 5,
    collectors: [{ countryId: "US", walletId: "tax", currency: "USD" }],
    heldLocal: new Map([["tax", 7]]),
    budgetIdOf: () => "federal",
    rateOf: () => 1,
    levyAnchorByCountry: { US: 2 },
    resetTargets: new Map([["US", resetTarget]]),
  });
  expect(sweeps).toHaveLength(2);
  expect(funding.legs[0]?.filter).toMatchObject({ cash: { $gte: 50 } });
  for (const move of [funding, returns, ...sweeps]) {
    expect(move.legs).toContainEqual(
      expect.objectContaining({
        collection: "resetNationalTreasuries",
        path: "cash",
        filter: expect.objectContaining(resetTarget.filter),
      })
    );
    expect(producerMoveLedgerLegs(move)?.some((l) => l.account === "government_cash:US:USD")).toBe(
      true
    );
  }
});

it("keeps fractional withholding in wage receipts and preserves a real tariff", () => {
  for (const tariff of [0, 0.15]) {
    const held = 0.1 + 0.2 + tariff;
    const sweeps = tariffSweepMoves({
      worldEpoch: "test",
      turn: 8,
      collectors: [{ countryId: "US", currency: "USD", walletId: "collector" }],
      heldLocal: new Map([["collector", held]]),
      budgetIdOf: () => "federal",
      rateOf: () => 1,
      federalWageWithholdingAnchorByCountry: { US: 0.1 },
      stateWageWithholdingAnchorByCountryState: { US: { CA: 0.2 } },
      stateBudgetIdByState: new Map([["CA", "state"]]),
    });
    const tariffs = sweeps.filter((m) => m.kind === "producer_tariff_treasury");
    expect(tariffs).toHaveLength(tariff ? 1 : 0);
    expect(tariffs[0]?.legs[0].amount ?? 0).toBeCloseTo(tariff, 10);
    let cash = held;
    for (const move of sweeps) {
      cash -= move.legs[0].amount;
      expect(cash).toBeGreaterThanOrEqual(0);
    }
    expect(cash).toBeCloseTo(0, 10);
  }
});
