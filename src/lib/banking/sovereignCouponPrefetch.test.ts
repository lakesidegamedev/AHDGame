import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { Bond } from "@/lib/db/types/bond";
import type { FederalBudget, FundedSovereignCouponClaim } from "@/lib/db/types/budget";
import {
  firstOpenSovereignCouponDueTurn,
  loadSovereignCouponPriorPayouts,
  settleFundedSovereignCoupons,
} from "./fundedSovereignCoupons";
import { loadSovereignCouponPass } from "./sovereignCouponPass";
import {
  couponBatchKey,
  readOpenCouponBounds,
  loadSovereignCouponSettlementPrefetch,
  type SovereignCouponClaimRecord,
} from "./sovereignCouponPrefetch";

const bondId = new ObjectId("650000000000000000000010");
const characterId = new ObjectId("650000000000000000000011");

function bond(): Bond {
  return {
    _id: bondId,
    issuerType: "sovereign",
    countryId: "US",
    currencyCode: "USD",
    couponRate: 4.8,
    holders: [{ characterId, units: 2 }],
    publicFloat: 10,
    defaulted: false,
    matured: false,
  } as unknown as Bond;
}

function savedBudget(db: InMemoryDb): FederalBudget & { treasuryCashLocal: number } {
  return db.collection("federalBudget").docs[0] as unknown as FederalBudget & {
    treasuryCashLocal: number;
  };
}

function openClaims(db: InMemoryDb): FundedSovereignCouponClaim[] {
  return (db.collection("sovereignCouponClaims").docs as unknown as SovereignCouponClaimRecord[])
    .filter((row) => row.settledTurn === undefined)
    .sort((a, b) => a.claim.dueTurn - b.claim.dueTurn || a.order - b.order)
    .map((row) => row.claim);
}

describe("settlement prefetch", () => {
  const payeeId = new ObjectId("650000000000000000000071");

  type PrefetchInput = Parameters<typeof loadSovereignCouponSettlementPrefetch>[1];
  type PrefetchBudget = PrefetchInput["budgets"][number];

  function prefetchClaim(
    id: string,
    budgetId: string,
    dueTurn: number,
    amountLocal: number,
    holder: { kind: "character"; id: string } | { kind: "publicFloat" }
  ): SovereignCouponClaimRecord {
    return {
      _id: id,
      budgetId,
      order: 0,
      createdAt: new Date(),
      claim: {
        id,
        bondId: bondId.toHexString(),
        dueTurn,
        countryId: budgetId,
        currencyCode: "USD",
        amountLocal,
        amountAnchor: amountLocal,
        anchorRate: 1,
        holders: [
          holder.kind === "publicFloat"
            ? { kind: "publicFloat", amountLocal, amountAnchor: amountLocal, currencyCode: "USD" }
            : {
                kind: "character",
                id: holder.id,
                amountLocal,
                amountAnchor: amountLocal,
                currencyCode: "USD",
                personalBalancePath: "cashOnHand",
              },
        ],
      } as unknown as FundedSovereignCouponClaim,
    };
  }

  function countCommands(db: InMemoryDb) {
    const counts = new Map<string, number>();
    const tracked = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "collection") return Reflect.get(target, prop, receiver);
        return (name: string) => {
          const collection = target.collection(name);
          return new Proxy(collection, {
            get(c, method, r) {
              const value = Reflect.get(c, method, r);
              if (typeof value !== "function") return value;
              return (...callArgs: unknown[]) => {
                const key = `${String(method)} ${name}`;
                counts.set(key, (counts.get(key) ?? 0) + 1);
                return (value as (...a: unknown[]) => unknown).apply(c, callArgs);
              };
            },
          });
        };
      },
    });
    return { db: tracked as unknown as Db, counts };
  }

  function settlementSnapshot(db: InMemoryDb): Record<string, unknown> {
    const normalize = (value: unknown): unknown => {
      if (value instanceof Date) return "date";
      if (value instanceof ObjectId) return value.toHexString();
      if (Array.isArray(value)) return value.map(normalize);
      if (value && typeof value === "object")
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
            key,
            normalize(inner),
          ])
        );
      return value;
    };
    const out: Record<string, unknown> = {};
    for (const [name, collection] of db.collections) out[name] = normalize(collection.docs);
    return out;
  }

  function settlementWorld(cashLocal: number): InMemoryDb {
    const db = createInMemoryDb();
    db.seed("federalBudget", [
      { _id: "US", countryId: "US", treasuryBalance: 0, treasuryCashLocal: cashLocal },
    ]);
    db.seed("characters", [{ _id: characterId, cashOnHand: 0 }]);
    db.seed("bondMarketPools", [{ _id: "USD", cashLocal: 0, lifetime: { couponsIn: 0 } }]);
    db.seed("sovereignCouponClaims", [
      prefetchClaim("sovereign-coupon:q:10", "US", 10, 400, {
        kind: "character",
        id: characterId.toHexString(),
      }),
      prefetchClaim("sovereign-coupon:q:11", "US", 11, 900, { kind: "publicFloat" }),
    ] as unknown as Array<Record<string, unknown>>);
    return db;
  }

  it("groups the per-budget probes once and folds in legacy array claims", async () => {
    const db = createInMemoryDb();
    db.seed("federalBudget", [
      { _id: "US", treasuryCashLocal: 500 },
      { _id: "FR", treasuryCashLocal: 0 },
    ]);
    db.seed("sovereignCouponClaims", [
      prefetchClaim("sovereign-coupon:u:8", "US", 8, 300, { kind: "publicFloat" }),
      prefetchClaim("sovereign-coupon:u:9", "US", 9, 200, {
        kind: "character",
        id: payeeId.toHexString(),
      }),
      prefetchClaim("sovereign-coupon:f:7", "FR", 7, 900, {
        kind: "character",
        id: payeeId.toHexString(),
      }),
    ] as unknown as Array<Record<string, unknown>>);
    db.seed("bankMoneyMoves", [
      {
        _id: couponBatchKey("US", 8),
        status: "applied",
        projectionsCompletedAt: new Date(),
        event: { meta: { claimIds: "sovereign-coupon:u:8" } },
      },
      {
        _id: couponBatchKey("US", 12),
        status: "applied",
        projectionsCompletedAt: new Date(),
        event: { meta: { claimIds: "sovereign-coupon:already-closed:12" } },
      },
      {
        _id: couponBatchKey("US", 7),
        kind: "sovereign_coupon_funded_batch_payout",
        status: "applied",
        projectionsCompletedAt: new Date(),
      },
      {
        _id: couponBatchKey("FR", 5),
        kind: "sovereign_coupon_funded_batch_payout",
        status: "partial",
      },
      { _id: couponBatchKey("UK", 12), status: "applied", projectionsCompletedAt: new Date() },
    ]);
    const legacy = prefetchClaim("sovereign-coupon:f:6", "FR", 6, 100, {
      kind: "publicFloat",
    }).claim;
    const budgets = [
      { _id: "US", treasuryCashLocal: 500 },
      { _id: "FR", treasuryCashLocal: 0, sovereignCouponClaims: [legacy] },
      { _id: "UK", treasuryCashLocal: 0 },
    ] as unknown as PrefetchBudget[];

    const aggregate = vi.spyOn(db.collection("sovereignCouponClaims"), "aggregate");
    const prefetch = await loadSovereignCouponSettlementPrefetch(db as unknown as Db, {
      budgets,
      turn: 12,
      receiptClaimIds: ["sovereign-coupon:u:9", "sovereign-coupon:missing:1"],
    });
    expect(aggregate).toHaveBeenCalledOnce();

    expect(prefetch.cashLocalByBudget.get("US")).toBe(500);
    expect(prefetch.cashLocalByBudget.get("FR")).toBe(0);
    expect(prefetch.firstOpenDueTurnByBudget.get("US")).toBe(8);
    expect(prefetch.smallestOpenClaimAmountByBudget.get("US")).toBe(200);
    // The legacy array claim is not in the store yet, but it is due first.
    expect(prefetch.firstOpenDueTurnByBudget.get("FR")).toBe(6);
    expect(prefetch.smallestOpenClaimAmountByBudget.get("FR")).toBe(100);
    expect([...(prefetch.receiptClaimIdsByBudget.get("US") ?? [])]).toEqual([
      "sovereign-coupon:u:9",
    ]);
    expect(prefetch.receiptClaimIdsByBudget.has("FR")).toBe(false);
    expect((prefetch.batchesByBudget.get("US") ?? []).map((batch) => batch._id)).toEqual([
      couponBatchKey("US", 8),
    ]);
    expect(prefetch.batchesByBudget.get("FR")?.map((batch) => batch._id)).toEqual([
      couponBatchKey("FR", 5),
    ]);
    expect(prefetch.batchesByBudget.has("UK")).toBe(false);

    // Same answers as the per-budget readers the phase used before.
    expect(prefetch.firstOpenDueTurnByBudget.get("US")).toBe(
      await firstOpenSovereignCouponDueTurn(db as unknown as Db, "US")
    );
  });

  it("limits both indexed orders per budget, even with repeated ids and settled claims", async () => {
    const db = createInMemoryDb();
    const store = db.collection("sovereignCouponClaims");
    db.seed("sovereignCouponClaims", [
      { budgetId: "US", claim: { dueTurn: 1, amountLocal: 1 }, settledTurn: 2 },
      { budgetId: "US", claim: { dueTurn: 20, amountLocal: 70 } },
      { budgetId: "US", claim: { dueTurn: 5, amountLocal: 100 } },
      { budgetId: "FR", claim: { dueTurn: 3, amountLocal: 60 } },
    ]);
    const aggregate = vi.spyOn(store, "aggregate");
    const read = (ids: string[]) => readOpenCouponBounds(db as unknown as Db, ids);
    expect(await read([])).toEqual([]);
    expect(aggregate).not.toHaveBeenCalled();
    const expected = [{ _id: "US", firstDueTurn: 5, smallestAmountLocal: 70 }];
    expect(await read(["US", "US", "clear"])).toEqual(expected);
    expect(aggregate).toHaveBeenCalledOnce();
    const stages = aggregate.mock.calls[0][0]!;
    expect(stages.filter((stage) => stage.$unionWith)).toHaveLength(3);
    expect(stages).toContainEqual({ $limit: 1 });
    expect(await read(["US", ...Array.from({ length: 50 }, (_, i) => String(i))])).toEqual(
      expected
    );
    expect(aggregate.mock.calls[1][0]).toContainEqual(
      expect.objectContaining({ $group: expect.anything() })
    );
  });

  it("uses the queue read once and takes the cash bound after tax collection", async () => {
    const db = settlementWorld(500);
    const budget = savedBudget(db);
    const tracked = countCommands(db);
    const openingBounds = readOpenCouponBounds(tracked.db, [String(budget._id)]);
    await openingBounds;
    budget.treasuryCashLocal = 950;
    const result = await loadSovereignCouponSettlementPrefetch(tracked.db, {
      budgets: [budget],
      turn: 12,
      receiptClaimIds: [],
      openingBounds,
    });
    expect(tracked.counts.get("aggregate sovereignCouponClaims")).toBe(1);
    expect(result.cashLocalByBudget.get("US")).toBe(950);
    expect(result.firstOpenDueTurnByBudget.get("US")).toBe(10);
  });

  it("loads affordable and receipt-owned claims once in due turn and book order", async () => {
    const db = settlementWorld(500);
    const budget = savedBudget(db);
    const claim = (id: string, due: number, amount: number, order: number) => ({
      ...prefetchClaim(id, "US", due, amount, { kind: "publicFloat" }),
      order,
    });
    db.seed("sovereignCouponClaims", [
      claim("second", 9, 20, 2),
      claim("late", 12, 50, 0),
      claim("first", 9, 30, 1),
      claim("over", 6, 51, 0),
      claim("owned", 8, 80, 0),
      { ...claim("settled", 7, 1, 0), settledTurn: 10 },
    ]);
    db.seed("bankMoneyMoves", [
      {
        _id: couponBatchKey("US", 10),
        kind: "sovereign_coupon_funded_batch_payout",
        turn: 10,
        status: "partial",
        event: { meta: { claimIds: ["owned", "first", "settled"] } },
      },
    ]);
    const prefetch = await loadSovereignCouponSettlementPrefetch(db as unknown as Db, {
      budgets: [budget],
      turn: 12,
      receiptClaimIds: [],
    });
    const pass = await loadSovereignCouponPass(db as unknown as Db, {
      turn: 12,
      forexEnabled: false,
      corporateQuotes: new Map(),
      prefetch,
      cashBounds: new Map([["US", 50]]),
      budgets: [{ budget, bonds: [], anchorRate: 1 }],
    });
    expect(pass.get("US")!.claims.map((row) => row.id)).toEqual([
      "owned",
      "first",
      "second",
      "sovereign-coupon:q:10",
      "late",
    ]);
  });

  it("prepares pool readiness only for claims admitted to the pass", async () => {
    const db = settlementWorld(500);
    const budget = savedBudget(db);
    const prefetch = await loadSovereignCouponSettlementPrefetch(db as unknown as Db, {
      budgets: [budget],
      turn: 12,
      receiptClaimIds: [],
    });
    const upsert = vi.spyOn(db.collection("bondMarketPools"), "bulkWrite");
    const prepared = await loadSovereignCouponPass(db as unknown as Db, {
      turn: 12,
      forexEnabled: false,
      corporateQuotes: new Map(),
      prefetch,
      cashBounds: new Map([["US", 500]]),
      budgets: [{ budget, bonds: [], anchorRate: 1 }],
    });
    expect([...prepared.get("US")!.readyClaimIds]).toEqual(["sovereign-coupon:q:10"]);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("settles the same fixture identically with and without the prefetch", async () => {
    const run = async (cashLocal: number, prefetched: boolean, boundLocal = cashLocal) => {
      const db = settlementWorld(cashLocal);
      const budget = savedBudget(db);
      const prefetch = prefetched
        ? await loadSovereignCouponSettlementPrefetch(db as unknown as Db, {
            budgets: [{ ...budget, treasuryCashLocal: boundLocal }],
            turn: 12,
            receiptClaimIds: [],
          })
        : undefined;
      await settleFundedSovereignCoupons(db as unknown as Db, budget, {
        turn: 12,
        bonds: [bond()],
        anchorRate: 1,
        forexEnabled: false,
        corporateQuotes: new Map(),
        priorPayouts: await loadSovereignCouponPriorPayouts(db as unknown as Db, 12),
        lockedCashBoundLocal: boundLocal,
        prefetch,
      });
      return settlementSnapshot(db);
    };
    // Funded settles claims through a grouped receipt; cashless skips the load
    // and the target-readiness work. Both paths must leave the same documents.
    for (const cashLocal of [1_000, 0]) {
      expect(await run(cashLocal, true)).toEqual(await run(cashLocal, false));
      // The phase bounds the load with the cash it read before accrual and bank
      // claims, which can exceed the cash the payout loop finally sees. The
      // looser bound only loads claims the authoritative read then drops.
      expect(await run(cashLocal, true, cashLocal + 5_000)).toEqual(await run(cashLocal, false));
    }
  });

  it("issues no claim or payee reads for a cashless budget", async () => {
    const db = settlementWorld(0);
    const budget = savedBudget(db);
    const prefetch = await loadSovereignCouponSettlementPrefetch(db as unknown as Db, {
      budgets: [budget],
      turn: 12,
      receiptClaimIds: [],
    });
    const tracked = countCommands(db);
    await settleFundedSovereignCoupons(tracked.db, budget, {
      turn: 12,
      bonds: [],
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes: new Map(),
      priorPayouts: await loadSovereignCouponPriorPayouts(db as unknown as Db, 12),
      lockedCashBoundLocal: 0,
      prefetch,
    });
    const reads = [...tracked.counts.keys()].filter((key) => !key.startsWith("createIndex"));
    // The only claim command left is the prune of already-paid history.
    expect(reads).toEqual(["deleteMany sovereignCouponClaims"]);

    // The same budget without the prefetch still probes its queue and payees.
    const plain = settlementWorld(0);
    const plainBudget = savedBudget(plain);
    const plainPrior = await loadSovereignCouponPriorPayouts(plain as unknown as Db, 12);
    const plainTracked = countCommands(plain);
    await settleFundedSovereignCoupons(plainTracked.db, plainBudget, {
      turn: 12,
      bonds: [],
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes: new Map(),
      priorPayouts: plainPrior,
      lockedCashBoundLocal: 0,
    });
    expect(plainTracked.counts.get("findOne sovereignCouponClaims")).toBe(1);
    expect(plainTracked.counts.get("distinct sovereignCouponClaims")).toBe(1);
    expect(plainTracked.counts.get("find sovereignCouponClaims")).toBe(1);
  });

  it("still freezes this turn's claim for a cashless budget", async () => {
    const db = settlementWorld(0);
    const budget = savedBudget(db);
    const prefetch = await loadSovereignCouponSettlementPrefetch(db as unknown as Db, {
      budgets: [budget],
      turn: 12,
      receiptClaimIds: [],
    });
    await settleFundedSovereignCoupons(db as unknown as Db, budget, {
      turn: 12,
      bonds: [bond()],
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes: new Map(),
      priorPayouts: await loadSovereignCouponPriorPayouts(db as unknown as Db, 12),
      lockedCashBoundLocal: 0,
      prefetch,
    });
    expect(openClaims(db)).toHaveLength(3);
    expect(savedBudget(db).treasuryCashLocal).toBe(0);
    expect(db.collection("bankMoneyMoves").docs).toHaveLength(0);
  });
});
