import { describe, it, expect } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CorpSnapshot } from "@/lib/turn/corporation/types";
import {
  applySubsidiaryAutoFunding,
  planAutoFundTransfers,
  selectAutoFundCandidates,
} from "./autoFund";

const parentId = new ObjectId("000000000000000000000001");
const subIdA = new ObjectId("00000000000000000000000a");
const subIdB = new ObjectId("00000000000000000000000b");
const totalShares = 10_000_000;

interface SubOpts {
  id?: ObjectId;
  cash?: number;
  parentPct?: number;
  formalized?: boolean;
  config?: Corporation["parentAutoFund"];
  currency?: string;
}

function makeSub(opts: SubOpts = {}): Corporation {
  return {
    _id: opts.id ?? subIdA,
    name: "Subsidiary",
    liquidCapital: opts.cash ?? 0,
    liquidCurrencyCode: opts.currency ?? "USD",
    countryId: "US",
    totalShares,
    shareholders: [
      {
        corporationId: parentId,
        shares: Math.round(((opts.parentPct ?? 60) / 100) * totalShares),
      },
    ],
    subsidiaryFormalizedAtTurn: (opts.formalized ?? true) ? 50 : undefined,
    parentAutoFund: opts.config,
  } as any as Corporation;
}

function makeParent(cash = 10_000): Corporation {
  return {
    _id: parentId,
    name: "Parent",
    liquidCapital: cash,
    liquidCurrencyCode: "USD",
    countryId: "US",
    totalShares,
    shareholders: [],
  } as any as Corporation;
}

const fixedConfig = (over: Partial<NonNullable<Corporation["parentAutoFund"]>> = {}) => ({
  setByCorpId: parentId,
  enabled: true,
  mode: "fixed" as const,
  fixedAmount: 1000,
  ...over,
});

const byId = (corps: readonly Corporation[]) =>
  new Map(corps.map((corp) => [corp._id.toHexString(), corp]));

const fx = (pairs: [CurrencyCode, number][]) => new Map<CurrencyCode, number>(pairs);

const plan = (
  subs: Corporation[],
  parent: Corporation,
  opts: { profit?: number; fxMap?: Map<CurrencyCode, number> } = {}
) =>
  planAutoFundTransfers({
    candidates: selectAutoFundCandidates(subs, new Map()),
    parentsById: byId([parent]),
    subsById: byId(subs),
    fxRatesByCurrency: opts.fxMap ?? fx([["USD", 1]]),
    profitAnchorByParentId: new Map([[parentId.toHexString(), opts.profit ?? 0]]),
  });

describe("auto-fund planning (unit rule)", () => {
  it("sends the configured fixed amount per turn", () => {
    const transfers = plan([makeSub({ config: fixedConfig() })], makeParent(10_000));
    expect(transfers).toHaveLength(1);
    expect(transfers[0]).toMatchObject({
      amountParent: 1000,
      amountSubsidiary: 1000,
      rescue: false,
    });
  });

  it("sends a share of the parent's turn profit, never of a loss", () => {
    const config = fixedConfig({ mode: "profitShare", fixedAmount: undefined, profitSharePct: 20 });
    const sub = makeSub({ config });
    expect(plan([sub], makeParent(10_000), { profit: 5000 })[0].amountParent).toBe(1000);
    expect(plan([sub], makeParent(10_000), { profit: -5000 })).toHaveLength(0);
  });

  it("converts across currencies at the quoted rate", () => {
    const sub = makeSub({ config: fixedConfig(), currency: "JPY" });
    const transfers = plan([sub], makeParent(10_000), {
      fxMap: fx([
        ["USD", 1],
        ["JPY", 150],
      ]),
    });
    expect(transfers[0]).toMatchObject({ amountParent: 1000, amountSubsidiary: 150_000 });
  });

  it("raises a fixed rule to rescue a subsidiary that ends in debt", () => {
    const config = fixedConfig({ fixedAmount: 100, keepOutOfDebt: true });
    const transfers = plan([makeSub({ cash: -400, config })], makeParent(10_000));
    expect(transfers[0]).toMatchObject({ amountParent: 400, rescue: true });
  });

  it("caps every transfer at the parent's available cash", () => {
    const transfers = plan([makeSub({ config: fixedConfig() })], makeParent(500));
    expect(transfers[0].amountParent).toBe(500);
  });

  it("serves rescues first and never overspends one parent's cash", () => {
    const growing = makeSub({ id: subIdA, config: fixedConfig({ fixedAmount: 800 }) });
    const indebted = makeSub({
      id: subIdB,
      cash: -600,
      config: fixedConfig({ fixedAmount: 100, keepOutOfDebt: true }),
    });
    const transfers = plan([growing, indebted], makeParent(1000));
    expect(transfers).toHaveLength(2);
    const rescue = transfers.find((t) => t.rescue);
    const growth = transfers.find((t) => !t.rescue);
    expect(rescue?.amountParent).toBe(600);
    expect(growth?.amountParent).toBe(400);
  });

  it("keeps only enabled, formalized subsidiaries still controlled by the setter", () => {
    const disabled = makeSub({ id: subIdA, config: fixedConfig({ enabled: false }) });
    const unformalized = makeSub({ id: subIdB, formalized: false, config: fixedConfig() });
    expect(selectAutoFundCandidates([disabled, unformalized], new Map())).toHaveLength(0);

    const controlLost = makeSub({ parentPct: 30, config: fixedConfig() });
    expect(selectAutoFundCandidates([controlLost], new Map())).toHaveLength(0);

    const strangerSet = fixedConfig({ setByCorpId: new ObjectId() });
    expect(selectAutoFundCandidates([makeSub({ config: strangerSet })], new Map())).toHaveLength(0);

    expect(selectAutoFundCandidates([makeSub({ config: fixedConfig() })], new Map())).toHaveLength(
      1
    );
  });
});

describe("applySubsidiaryAutoFunding (turn caller)", () => {
  function world(parent: Corporation, ...subs: Corporation[]) {
    const memory = createInMemoryDb();
    memory.seed("corporations", [parent, ...subs] as any);
    return memory;
  }

  const run = (
    db: Db,
    opts: {
      turn?: number;
      corporations?: Corporation[];
      snapshots?: { corpId: ObjectId; income: number }[];
    } = {}
  ) =>
    applySubsidiaryAutoFunding(db, {
      turn: opts.turn ?? 100,
      now: new Date("2027-01-02T00:00:00Z"),
      corporations: opts.corporations ?? [],
      corpSnapshots: (opts.snapshots ?? []).map((s) => s as unknown as CorpSnapshot),
      fxRatesByCurrency: fx([["USD", 1]]),
    });

  const balances = (memory: ReturnType<typeof world>) =>
    memory.collection("corporations").docs.map((d) => d.liquidCapital);

  it("moves cash once per turn, journalled and logged for both sides", async () => {
    const sub = makeSub({ cash: 0, config: fixedConfig() });
    const memory = world(makeParent(10_000), sub);
    const result = await run(memory as unknown as Db, { corporations: [sub] });
    expect(result).toMatchObject({ applied: 1, skipped: 0, errors: [], totalAnchor: 1000 });

    expect(balances(memory)).toEqual([9000, 1000]);
    const tx = memory.collection("financialTxLog").docs as any as Array<{
      meta: { kind: string };
      amount: number;
      anchorAmount: number;
      currencyCode: string;
      counterpartyId: ObjectId;
    }>;
    expect(tx).toHaveLength(2);
    expect(tx.find((d) => d.meta.kind === "parent_auto_fund")).toMatchObject({
      amount: -1000,
      anchorAmount: -1000,
      currencyCode: "USD",
    });
    expect(tx.find((d) => d.meta.kind === "subsidiary_auto_fund_received")).toMatchObject({
      amount: 1000,
      counterpartyId: parentId,
    });
    expect(
      (memory.collection("corporations").docs[1] as any as Corporation).parentAutoFund?.lastApplied
    ).toMatchObject({
      turn: 100,
      amountParent: 1000,
      amountSubsidiary: 1000,
    });
  });

  it("a retried turn never pays twice, the next turn pays again", async () => {
    const sub = makeSub({ cash: 0, config: fixedConfig() });
    const memory = world(makeParent(10_000), sub);
    await run(memory as unknown as Db, { corporations: [sub] });
    await run(memory as unknown as Db, { corporations: [sub] });
    expect(balances(memory)).toEqual([9000, 1000]);
    expect(memory.collection("financialTxLog").docs).toHaveLength(2);

    const next = await run(memory as unknown as Db, { turn: 101, corporations: [sub] });
    expect(next.applied).toBe(1);
    expect(balances(memory)).toEqual([8000, 2000]);
    expect(memory.collection("financialTxLog").docs).toHaveLength(4);
  });

  it("funds a share of the parent's turn profit from the snapshots", async () => {
    const config = fixedConfig({ mode: "profitShare", fixedAmount: undefined, profitSharePct: 25 });
    const sub = makeSub({ config });
    const memory = world(makeParent(10_000), sub);
    const result = await run(memory as unknown as Db, {
      corporations: [sub],
      snapshots: [{ corpId: parentId, income: 5000 }],
    });
    expect(result.applied).toBe(1);
    expect(balances(memory)).toEqual([8750, 1250]);
  });

  it("skips quietly when control is gone or the parent has no spare cash", async () => {
    const lost = makeSub({ parentPct: 30, config: fixedConfig() });
    const brokeParentWorld = world(makeParent(0), lost);
    const lostResult = await run(brokeParentWorld as unknown as Db, { corporations: [lost] });
    expect(lostResult).toMatchObject({ applied: 0, errors: [] });
    expect(balances(brokeParentWorld)).toEqual([0, 0]);

    const sub = makeSub({ cash: 0, config: fixedConfig() });
    const memory = world(makeParent(0), sub);
    const result = await run(memory as unknown as Db, { corporations: [sub] });
    expect(result).toMatchObject({ applied: 0, errors: [] });
    expect(memory.collection("financialTxLog").docs).toHaveLength(0);
  });

  it("rescues an indebted subsidiary ahead of a healthy one under one parent", async () => {
    const growing = makeSub({ id: subIdA, config: fixedConfig({ fixedAmount: 800 }) });
    const indebted = makeSub({
      id: subIdB,
      cash: -600,
      config: fixedConfig({ fixedAmount: 100, keepOutOfDebt: true }),
    });
    const memory = world(makeParent(1000), growing, indebted);
    const result = await run(memory as unknown as Db, { corporations: [growing, indebted] });
    expect(result).toMatchObject({ applied: 2, totalAnchor: 1000, errors: [] });
    expect(balances(memory)).toEqual([0, 400, 0]);
    expect(memory.collection("financialTxLog").docs).toHaveLength(4);
  });
});
