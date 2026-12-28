import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { Bond } from "@/lib/db/types/bond";
import type { FederalBudget, FundedSovereignCouponClaim } from "@/lib/db/types/budget";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { perTurnCouponPayment } from "@/lib/constants/bonds";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import {
  couponBatchKey,
  firstOpenSovereignCouponDueTurn,
  loadCappedSettleableOpenSovereignCouponClaims,
  loadSettleableOpenSovereignCouponClaims,
  loadSovereignCouponPriorPayouts,
  openSovereignCouponPoolCurrencies,
  settleableSovereignCouponHolderKeys,
  settleFundedSovereignCoupons,
  unfinishedSovereignCouponBatchClaimIds,
  type SovereignCouponClaimRecord,
} from "./fundedSovereignCoupons";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";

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

function world(treasuryCashLocal = 1_000): InMemoryDb {
  const db = createInMemoryDb();
  db.seed("federalBudget", [{ _id: "US", countryId: "US", treasuryBalance: 0, treasuryCashLocal }]);
  db.seed("characters", [{ _id: characterId, cashOnHand: 0 }]);
  db.seed("bondMarketPools", [{ _id: "USD", cashLocal: 0, lifetime: { couponsIn: 0 } }]);
  return db;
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

describe("funded sovereign coupon claims", () => {
  it("pays the full claim when a large pool needs a separate cash remainder", async () => {
    const db = world(15_000);
    const openingPool = 100_000_000_000_000;
    db.collection("bondMarketPools").docs[0].cashLocal = openingPool;
    const coupon = { ...bond(), couponRate: 4.848, publicFloat: 1, holders: [] };
    const input = {
      turn: 12,
      bonds: [coupon],
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes: new Map(),
    };
    const owed = perTurnCouponPayment(coupon.couponRate, BOND_UNIT_FACE_VALUE);
    for (const turn of [12, 12, 13, 13]) {
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), { ...input, turn });
    }
    const pool = db.collection("bondMarketPools").docs[0];
    expect(openClaims(db)).toEqual([]);
    expect(savedBudget(db).treasuryCashLocal).toBeCloseTo(15_000 - 2 * owed, 10);
    expect(Number(pool.cashLocal) - openingPool).toBe(2.015625);
    expect(Number(pool.cashLocal) - openingPool + Number(pool.cashRemainderLocal)).toBeCloseTo(
      2 * owed,
      10
    );
  });

  it("debits Treasury once and pays public float plus frozen non-bank holders", async () => {
    const db = world();
    const args = {
      turn: 12,
      bonds: [bond()],
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes: new Map(),
    };
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), args);
    const amount = perTurnCouponPayment(4.8, BOND_UNIT_FACE_VALUE) * 12;
    expect(savedBudget(db).treasuryCashLocal).toBe(1_000 - amount);
    const cashLegs = db
      .collection("ledgerEntries")
      .docs.flatMap(
        (row) =>
          row.legs as Array<{ account: string; role: string; amount: number; anchorAmount: number }>
      )
      .filter((leg) => leg.account === "government_cash:US:USD" && leg.role === "primary");
    expect(cashLegs.reduce((sum, leg) => sum + leg.amount, 0)).toBe(-amount);
    const payeeLegs = db
      .collection("ledgerEntries")
      .docs.flatMap((row) => row.legs as { account: string; amount: number; role: string }[])
      .filter((leg) => leg.role === "primary");
    expect(
      payeeLegs
        .filter((leg) => leg.account === `character:${characterId}:USD`)
        .reduce((sum, leg) => sum + leg.amount, 0)
    ).toBe(amount / 6);
    expect(
      payeeLegs
        .filter((leg) => leg.account === "bond_pool:USD:USD")
        .reduce((sum, leg) => sum + leg.amount, 0)
    ).toBe((amount * 10) / 12);
    expect((db.collection("characters").docs[0] as { cashOnHand: number }).cashOnHand).toBe(
      amount / 6
    );
    expect(db.collection("bondMarketPools").docs[0].cashLocal).toBe((amount * 10) / 12);
    expect(
      (db.collection("bondMarketPools").docs[0] as { lifetime: { couponsIn: number } }).lifetime
        .couponsIn
    ).toBe((amount * 10) / 12);
    expect(openClaims(db)).toEqual([]);
    expect(savedBudget(db).sovereignCouponFrozenThrough).toEqual({
      [`b${bondId.toHexString()}`]: 12,
    });
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), args);
    expect(savedBudget(db).treasuryCashLocal).toBe(1_000 - amount);
    expect(db.collection("ledgerEntries").docs).toHaveLength(2);
    expect(openClaims(db)).toEqual([]);
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      bonds: [
        {
          ...bond(),
          holders: [{ characterId: new ObjectId("650000000000000000000099"), units: 50 }],
        },
      ],
      anchorRate: 8,
      forexEnabled: true,
    });
    expect(openClaims(db)).toEqual([]);
    expect(savedBudget(db).treasuryCashLocal).toBe(1_000 - amount);
    expect((db.collection("characters").docs[0] as { cashOnHand: number }).cashOnHand).toBe(
      amount / 6
    );
  });

  it("retains an unfunded frozen claim, then pays its original quote once when cash arrives", async () => {
    const db = world(0);
    const original = bond();
    const args = {
      turn: 12,
      bonds: [original],
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes: new Map(),
    };
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), args);
    const claims = openClaims(db) ?? [];
    expect(claims).toHaveLength(1);
    const frozen = JSON.stringify(claims[0]);
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      bonds: [
        {
          ...bond(),
          couponRate: 99,
          holders: [{ corporationId: new ObjectId("650000000000000000000099"), units: 80 }],
        } as unknown as Bond,
      ],
      anchorRate: 7,
      corporateQuotes: new Map(),
    });
    expect(JSON.stringify(openClaims(db)?.[0])).toBe(frozen);
    savedBudget(db).treasuryCashLocal = 100;
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      turn: 13,
      bonds: [],
      anchorRate: 2,
      forexEnabled: true,
    });
    expect(savedBudget(db).treasuryCashLocal).toBe(100 - claims[0].amountLocal);
    expect((db.collection("characters").docs[0] as { cashOnHand: number }).cashOnHand).toBe(
      claims[0].amountLocal / 6
    );
    expect(openClaims(db)).toEqual([]);
    expect(frozen).toContain('"anchorRate":1');
  });

  it("resumes the original partial payment after a recipient credit crash", async () => {
    const db = world();
    const args = {
      turn: 12,
      bonds: [bond()],
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes: new Map(),
    };
    const crash = withInjectedCrash(db, {
      collection: "characters",
      op: "updateOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(settleFundedSovereignCoupons(crash.db, savedBudget(db), args)).rejects.toThrow(
      "crash"
    );
    const cashAfterCrash = savedBudget(db).treasuryCashLocal;
    const poolAfterCrash = db.collection("bondMarketPools").docs[0].cashLocal;
    const characterAfterCrash = (db.collection("characters").docs[0] as { cashOnHand: number })
      .cashOnHand;
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      turn: 13,
      bonds: [
        {
          ...bond(),
          couponRate: 90,
          publicFloat: 100,
          holders: [],
          matured: true,
        },
      ],
      anchorRate: 25,
      forexEnabled: true,
    });
    expect(savedBudget(db).treasuryCashLocal).toBe(cashAfterCrash);
    expect(db.collection("bondMarketPools").docs[0].cashLocal).toBe(poolAfterCrash);
    expect((db.collection("characters").docs[0] as { cashOnHand: number }).cashOnHand).toBe(
      characterAfterCrash
    );
    expect(openClaims(db)).toEqual([]);
  });

  it("keeps a frozen corporate denomination and leaves arrears when the target changes currency", async () => {
    const corpId = new ObjectId("650000000000000000000012");
    const db = world(0);
    db.seed("corporations", [
      { _id: corpId, countryId: "US", liquidCurrencyCode: "USD", liquidCapital: 0 },
    ]);
    const corporateBond = {
      ...bond(),
      holders: [{ corporationId: corpId, units: 2 }],
    } as unknown as Bond;
    const corporateQuotes = new Map([
      [
        corpId.toHexString(),
        {
          id: corpId.toHexString(),
          countryId: "US",
          currencyCode: "USD" as CurrencyCode,
          localPerAnchor: 1,
          currencyFieldPresent: true,
          currencyFieldValue: "USD",
          currencyUsesCountryFallback: false,
        },
      ],
    ]);
    const args = {
      turn: 12,
      bonds: [corporateBond],
      anchorRate: 1,
      forexEnabled: true,
      corporateQuotes,
    };
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), args);
    const claim = openClaims(db)?.[0];
    expect(claim?.holders.map((holder) => holder.kind)).toEqual(["publicFloat", "corporation"]);
    expect(claim?.holders[1].payeeCurrencyCode).toBe("USD");
    const treasuryAfterFirstAttempt = savedBudget(db).treasuryCashLocal;
    db.collection("corporations").docs[0].liquidCurrencyCode = "EUR";
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      turn: 13,
      bonds: [],
      corporateQuotes: new Map(),
    });
    expect(savedBudget(db).treasuryCashLocal).toBe(treasuryAfterFirstAttempt);
    expect((db.collection("corporations").docs[0] as { liquidCapital: number }).liquidCapital).toBe(
      0
    );
    expect(openClaims(db)).toEqual([claim]);
    db.collection("corporations").docs[0].liquidCurrencyCode = "USD";
    savedBudget(db).treasuryCashLocal = 100;
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      turn: 14,
      bonds: [],
      corporateQuotes: new Map(),
    });
    expect((db.collection("corporations").docs[0] as { liquidCapital: number }).liquidCapital).toBe(
      claim!.holders[1].amountAnchor
    );
    expect(openClaims(db)).toEqual([]);
  });

  it("groups corporate claims into one receipt under the debt service split", async () => {
    const corpId = new ObjectId("650000000000000000000015");
    const db = world(0);
    db.seed("corporations", [
      { _id: corpId, countryId: "US", liquidCurrencyCode: "USD", liquidCapital: 0 },
    ]);
    const corporateBond = {
      ...bond(),
      holders: [{ corporationId: corpId, units: 2 }],
    } as unknown as Bond;
    const corporateQuotes = new Map([
      [
        corpId.toHexString(),
        {
          id: corpId.toHexString(),
          countryId: "US",
          currencyCode: "USD" as CurrencyCode,
          localPerAnchor: 1,
          currencyFieldPresent: true,
          currencyFieldValue: "USD",
          currencyUsesCountryFallback: false,
        },
      ],
    ]);
    const args = { bonds: [corporateBond], anchorRate: 1, forexEnabled: true, corporateQuotes };
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), { ...args, turn: 12 });
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), { ...args, turn: 13 });
    const owed = openClaims(db);
    expect(owed).toHaveLength(2);
    savedBudget(db).treasuryCashLocal = 1_000;
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      turn: 14,
      bonds: [],
      corporateQuotes: new Map(),
      fiscalScale: 0.5,
      claimLoadLimit: 10,
    });
    expect(openClaims(db)).toEqual([]);
    const moves = db.collection("bankMoneyMoves").docs.map((move) => String(move._id));
    expect(moves).toContain(couponBatchKey("US", 14));
    expect(moves.some((id) => id.includes(":attempt:"))).toBe(false);
    // The corporation is paid at face, the bond pool at half.
    const corpFace = owed.reduce((sum, claim) => sum + claim.holders[1].amountAnchor, 0);
    expect((db.collection("corporations").docs[0] as { liquidCapital: number }).liquidCapital).toBe(
      corpFace
    );
    const poolFace = owed.reduce((sum, claim) => sum + claim.holders[0].amountLocal, 0);
    expect(
      (db.collection("bondMarketPools").docs[0] as { cashLocal: number }).cashLocal
    ).toBeCloseTo(poolFace * 0.5);
  });

  it("guards country-derived corporate currency and batches recipient lookups across claims", async () => {
    const corpId = new ObjectId("650000000000000000000013");
    const secondCharacterId = new ObjectId("650000000000000000000014");
    const db = world();
    db.seed("corporations", [
      { _id: corpId, countryId: "US", liquidCurrencyCode: null, liquidCapital: 0 },
    ]);
    db.seed("characters", [
      { _id: characterId, cashOnHand: 0 },
      { _id: secondCharacterId, cashOnHand: 0 },
    ]);
    const characterFind = vi.spyOn(db.collection("characters"), "find");
    const corporateBond = {
      ...bond(),
      holders: [{ corporationId: corpId, units: 2 }],
    } as unknown as Bond;
    const secondBond = {
      ...bond(),
      _id: new ObjectId("650000000000000000000015"),
      publicFloat: 0,
      holders: [{ characterId: secondCharacterId, units: 1 }],
    } as unknown as Bond;
    const corporateQuotes = new Map([
      [
        corpId.toHexString(),
        {
          id: corpId.toHexString(),
          countryId: "US",
          currencyCode: "USD" as CurrencyCode,
          localPerAnchor: 1,
          currencyFieldPresent: true,
          currencyFieldValue: null,
          currencyUsesCountryFallback: true,
        },
      ],
    ]);
    const args = {
      turn: 12,
      bonds: [corporateBond, secondBond],
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes,
    };
    db.collection("federalBudget").docs[0].treasuryCashLocal = 0;
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), args);
    expect(characterFind).toHaveBeenCalledTimes(1);
    const claims = openClaims(db) ?? [];
    expect(claims).toHaveLength(2);
    db.collection("corporations").docs[0].countryId = "FR";
    savedBudget(db).treasuryCashLocal = 100;
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      bonds: [],
      turn: 13,
    });
    expect(savedBudget(db).treasuryCashLocal).toBe(100 - claims[1]!.amountLocal);
    expect((db.collection("corporations").docs[0] as { liquidCapital: number }).liquidCapital).toBe(
      0
    );
    expect(openClaims(db)).toEqual([claims[0]]);
    const secondCharacter = db
      .collection("characters")
      .docs.find((doc) => (doc._id as ObjectId).equals(secondCharacterId));
    expect((secondCharacter as { cashOnHand: number }).cashOnHand).toBeGreaterThan(0);
  });

  it("does not journal a rejected attempt per arrears claim when Treasury cannot cover it", async () => {
    const db = world(0);
    const bonds = Array.from({ length: 50 }, (_, i) => ({
      ...bond(),
      _id: new ObjectId(`6500000000000000000010${String(i).padStart(2, "0")}`),
    })) as Bond[];
    const args = { anchorRate: 1, forexEnabled: false, corporateQuotes: new Map() };
    for (let turn = 12; turn < 16; turn++)
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn,
        bonds,
      });
    const claims = openClaims(db) ?? [];
    expect(claims).toHaveLength(200);

    const writes = new Map<string, number>();
    const counted = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "collection") return Reflect.get(target, prop, receiver);
        return (name: string) => {
          const inner = target.collection(name);
          return new Proxy(inner, {
            get(c, method, r) {
              const value = Reflect.get(c, method, r);
              if (typeof value !== "function") return value;
              return (...callArgs: unknown[]) => {
                writes.set(name, (writes.get(name) ?? 0) + 1);
                return value.apply(c, callArgs);
              };
            },
          });
        };
      },
    });
    await settleFundedSovereignCoupons(counted as unknown as Db, savedBudget(db), {
      ...args,
      turn: 16,
      bonds: [],
    });
    expect(openClaims(db)).toHaveLength(200);
    expect(savedBudget(db).treasuryCashLocal).toBe(0);
    expect(db.collection("bankMoneyMoves").docs).toHaveLength(0);
    const commands = [...writes.values()].reduce((sum, n) => sum + n, 0);
    expect(commands).toBeLessThan(10);

    // Cash for exactly two claims pays the first two in order and defers the rest.
    savedBudget(db).treasuryCashLocal = claims[0].amountLocal * 2;
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      turn: 17,
      bonds: [],
    });
    expect(savedBudget(db).treasuryCashLocal).toBeCloseTo(0, 9);
    expect(openClaims(db)).toEqual(claims.slice(2));
    expect(
      db.collection("bankMoneyMoves").docs.filter((doc) => doc.status === "rejected")
    ).toHaveLength(0);
  });

  it("keeps the budget document flat while unfunded arrears accumulate", async () => {
    const db = world(0);
    const bonds = Array.from({ length: 50 }, (_, i) => ({
      ...bond(),
      _id: new ObjectId(`6500000000000000000020${String(i).padStart(2, "0")}`),
    })) as Bond[];
    const args = { anchorRate: 1, forexEnabled: false, corporateQuotes: new Map() };
    const sizes: number[] = [];
    for (let turn = 12; turn < 16; turn++) {
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn,
        bonds,
      });
      sizes.push(JSON.stringify(savedBudget(db)).length);
    }
    expect(openClaims(db)).toHaveLength(200);
    expect(savedBudget(db).sovereignCouponClaims ?? []).toEqual([]);
    // Only the per-bond frozen-through mark lives on the budget, so it stops growing.
    expect(new Set(sizes).size).toBe(1);
    expect(Object.keys(savedBudget(db).sovereignCouponFrozenThrough ?? {})).toHaveLength(50);
    expect(savedBudget(db).sovereignCouponFrozenThrough?.[`b${bonds[0]._id.toHexString()}`]).toBe(
      15
    );
  });

  it("freezes a turn's claims with one batched install, not a write per bond", async () => {
    const db = world(0);
    const bonds = Array.from({ length: 40 }, (_, i) => ({
      ...bond(),
      _id: new ObjectId(`6500000000000000000030${String(i).padStart(2, "0")}`),
    })) as Bond[];
    const budgetWrites = vi.spyOn(db.collection("federalBudget"), "updateOne");
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      turn: 12,
      bonds,
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes: new Map(),
    });
    expect(openClaims(db)).toHaveLength(40);
    expect(budgetWrites).toHaveBeenCalledTimes(1);
    // A replay of the same turn freezes nothing twice.
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      turn: 12,
      bonds,
      anchorRate: 9,
      forexEnabled: false,
      corporateQuotes: new Map(),
    });
    expect(openClaims(db)).toHaveLength(40);
    expect(openClaims(db).every((claim) => claim.anchorRate === 1)).toBe(true);
  });

  it("moves legacy array claims into the store without changing their frozen terms", async () => {
    const db = world(0);
    const args = {
      turn: 12,
      bonds: [bond()],
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes: new Map(),
    };
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), args);
    const frozen = openClaims(db);
    expect(frozen).toHaveLength(1);
    // Put the world back in the pre-store shape: the claim on the budget array only.
    db.collection("sovereignCouponClaims").docs.length = 0;
    savedBudget(db).sovereignCouponClaims = frozen;

    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      turn: 13,
      bonds: [],
    });
    expect(savedBudget(db).sovereignCouponClaims).toEqual([]);
    expect(openClaims(db)).toEqual(frozen);
    expect(db.collection("bankMoneyMoves").docs).toHaveLength(0);

    savedBudget(db).treasuryCashLocal = 100;
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      turn: 14,
      bonds: [],
    });
    expect(savedBudget(db).treasuryCashLocal).toBe(100 - frozen[0].amountLocal);
    expect(openClaims(db)).toEqual([]);
    expect((db.collection("characters").docs[0] as { cashOnHand: number }).cashOnHand).toBe(
      frozen[0].amountLocal / 6
    );
  });

  it("leaves a legacy claim with a journaled payout on the array for its own plan to finish", async () => {
    const db = world(0);
    const args = {
      turn: 12,
      bonds: [bond()],
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes: new Map(),
    };
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), args);
    const [claim] = openClaims(db);
    db.collection("sovereignCouponClaims").docs.length = 0;
    savedBudget(db).sovereignCouponClaims = [claim];
    db.seed("bankMoneyMoves", [
      { _id: `${claim.id}:attempt:12`, status: "partial", kind: "sovereign_coupon_funded_payout" },
    ]);
    const resume = vi.spyOn(await import("@/lib/banking/settlementJournal"), "resumeSettlement");
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      turn: 13,
      bonds: [],
    }).catch(() => undefined);
    expect(savedBudget(db).sovereignCouponClaims).toEqual([claim]);
    expect(openClaims(db)).toEqual([]);
    expect(resume).toHaveBeenCalledWith(expect.anything(), `${claim.id}:attempt:12`);
    resume.mockRestore();
  });

  it("prunes a paid claim record once its receipt is acknowledged", async () => {
    const db = world();
    const args = {
      turn: 12,
      bonds: [bond()],
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes: new Map(),
    };
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), args);
    const records = db.collection("sovereignCouponClaims")
      .docs as unknown as SovereignCouponClaimRecord[];
    expect(records).toHaveLength(1);
    expect(records[0].settledTurn).toBe(12);
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      ...args,
      turn: 13,
      bonds: [],
    });
    expect(db.collection("sovereignCouponClaims").docs).toHaveLength(0);
    // The frozen-through mark still stops the paid turn from being frozen again.
    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), args);
    expect(db.collection("sovereignCouponClaims").docs).toHaveLength(0);
  });

  describe("grouped public-float payout", () => {
    const floatBonds = (count: number, prefix: string, publicFloat = 10) =>
      Array.from({ length: count }, (_, i) => ({
        ...bond(),
        _id: new ObjectId(`${prefix}${String(i).padStart(2, "0")}`),
        holders: [],
        publicFloat,
      })) as Bond[];
    const args = { anchorRate: 1, forexEnabled: false, corporateQuotes: new Map() };
    const pool = (db: InMemoryDb) =>
      db.collection("bondMarketPools").docs[0] as unknown as {
        cashLocal: number;
        lifetime: { couponsIn: number };
      };
    const moves = (db: InMemoryDb) => db.collection("bankMoneyMoves").docs;

    it("pays every funded pure public-float claim through one receipt", async () => {
      const db = world(1_000_000);
      const bonds = floatBonds(32, "6500000000000000000040");
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 12,
        bonds,
      });
      const records = db.collection("sovereignCouponClaims")
        .docs as unknown as SovereignCouponClaimRecord[];
      const total = records.reduce((sum, row) => sum + row.claim.amountLocal, 0);
      expect(records).toHaveLength(32);
      expect(records.every((row) => row.settledTurn === 12)).toBe(true);
      expect(moves(db).map((doc) => doc._id)).toEqual([couponBatchKey("US", 12)]);
      expect(moves(db)[0].status).toBe("applied");
      expect(savedBudget(db).treasuryCashLocal).toBe(1_000_000 - total);
      expect(pool(db).cashLocal).toBe(total);
      expect(pool(db).lifetime.couponsIn).toBe(total);

      // An exact replay of the turn moves nothing and writes no second receipt.
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 12,
        bonds,
      });
      expect(moves(db)).toHaveLength(1);
      expect(savedBudget(db).treasuryCashLocal).toBe(1_000_000 - total);
      expect(pool(db).cashLocal).toBe(total);
      expect(pool(db).lifetime.couponsIn).toBe(total);
    });

    it("keeps frozen quotes per claim and values the receipt at their frozen sum", async () => {
      const db = world(0);
      const bonds = floatBonds(3, "6500000000000000000041");
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 12,
        bonds,
        anchorRate: 2,
      });
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 13,
        bonds,
        anchorRate: 5,
      });
      const claims = openClaims(db);
      expect(claims.map((claim) => claim.anchorRate)).toEqual([2, 2, 2, 5, 5, 5]);
      savedBudget(db).treasuryCashLocal = 1_000_000;
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 14,
        bonds: [],
        anchorRate: 9,
      });
      expect(openClaims(db)).toEqual([]);
      const receipt = moves(db)[0] as unknown as {
        legs: Array<{ amount: number; valuation: { localPerAnchor: number } }>;
      };
      const local = claims.reduce((sum, claim) => sum + claim.amountLocal, 0);
      const anchor = claims.reduce((sum, claim) => sum + claim.amountLocal / claim.anchorRate, 0);
      expect(receipt.legs[0].amount).toBe(local);
      expect(receipt.legs[0].valuation.localPerAnchor).toBeCloseTo(local / anchor, 12);
      const stored = (
        db.collection("sovereignCouponClaims").docs as unknown as SovereignCouponClaimRecord[]
      ).map((row) => row.claim);
      expect(stored).toEqual(claims);
    });

    it("pays the oldest arrears first and leaves what cash cannot cover queued", async () => {
      const db = world(0);
      const bonds = floatBonds(4, "6500000000000000000042");
      for (const turn of [12, 13])
        await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
          ...args,
          turn,
          bonds,
        });
      const claims = openClaims(db);
      expect(claims).toHaveLength(8);
      savedBudget(db).treasuryCashLocal = claims[0].amountLocal * 5;
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 14,
        bonds: [],
      });
      expect(openClaims(db)).toEqual(claims.slice(5));
      expect(savedBudget(db).treasuryCashLocal).toBe(0);
      expect(moves(db)).toHaveLength(1);
      expect(moves(db).filter((doc) => doc.status === "rejected")).toHaveLength(0);
    });

    it("closes claims from the landed receipt after a crash, without paying twice", async () => {
      const db = world(1_000_000);
      const bonds = floatBonds(5, "6500000000000000000043");
      const crash = withInjectedCrash(db, {
        collection: "sovereignCouponClaims",
        op: "bulkWrite",
        onCall: 1,
      });
      await expect(
        settleFundedSovereignCoupons(crash.db, savedBudget(db), { ...args, turn: 12, bonds })
      ).rejects.toThrow("crash");
      const cash = savedBudget(db).treasuryCashLocal;
      const poolCash = pool(db).cashLocal;
      expect(openClaims(db)).toHaveLength(5);
      expect(cash).toBeLessThan(1_000_000);

      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 13,
        bonds: [],
      });
      expect(openClaims(db)).toEqual([]);
      expect(savedBudget(db).treasuryCashLocal).toBe(cash);
      expect(pool(db).cashLocal).toBe(poolCash);
      expect(moves(db).map((doc) => doc._id)).toEqual([couponBatchKey("US", 12)]);
    });

    it("resumes a partial per-claim receipt on its own key and batches the rest", async () => {
      const db = world(1_000_000);
      const [first, ...rest] = floatBonds(3, "6500000000000000000044");
      const crash = withInjectedCrash(db, {
        collection: "bondMarketPools",
        op: "updateOne",
        matches: (callArgs) =>
          JSON.stringify(callArgs[1] ?? {}).includes("cashLocal") &&
          !JSON.stringify(callArgs[1] ?? {}).includes("setOnInsert"),
        onCall: 1,
      });
      // Seed a legacy per-claim attempt: a claim with a corporate holder takes
      // the per-claim path, crashing between its Treasury debit and pool credit.
      const corpId = new ObjectId("650000000000000000000016");
      db.seed("corporations", [
        { _id: corpId, countryId: "US", liquidCurrencyCode: "USD", liquidCapital: 0 },
      ]);
      await expect(
        settleFundedSovereignCoupons(crash.db, savedBudget(db), {
          ...args,
          corporateQuotes: new Map([
            [
              corpId.toHexString(),
              {
                id: corpId.toHexString(),
                countryId: "US",
                currencyCode: "USD" as CurrencyCode,
                localPerAnchor: 1,
                currencyFieldPresent: true,
                currencyFieldValue: "USD",
                currencyUsesCountryFallback: false,
              },
            ],
          ]),
          turn: 12,
          bonds: [{ ...first, holders: [{ corporationId: corpId, units: 2 }] } as unknown as Bond],
        })
      ).rejects.toThrow("crash");
      const legacyKey = moves(db)[0]._id as string;
      expect(legacyKey).toMatch(/:attempt:12$/);
      expect(moves(db)[0].status).toBe("partial");

      const resume = vi.spyOn(await import("./settlementJournal"), "resumeSettlement");
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 13,
        bonds: rest,
      });
      expect(resume).toHaveBeenCalledWith(expect.anything(), legacyKey);
      resume.mockRestore();
      expect(openClaims(db)).toEqual([]);
      expect(
        moves(db)
          .map((doc) => doc._id)
          .sort()
      ).toEqual([legacyKey, couponBatchKey("US", 13)].sort());
      const batch = moves(db).find((doc) => doc._id === couponBatchKey("US", 13)) as unknown as {
        event: { meta: { claimIds: string } };
      };
      expect(batch.event.meta.claimIds.split(",")).toHaveLength(2);
      expect(batch.event.meta.claimIds).not.toContain(first._id.toHexString());
    });

    // A batch receipt written but crashed before its Treasury debit landed.
    const unstartedBatch = async (db: InMemoryDb, bonds: Bond[], turn: number) => {
      const crash = withInjectedCrash(db, {
        collection: "federalBudget",
        op: "updateOne",
        matches: (callArgs) => JSON.stringify(callArgs[1] ?? {}).includes("treasuryCashLocal"),
        onCall: 1,
      });
      await expect(
        settleFundedSovereignCoupons(crash.db, savedBudget(db), { ...args, turn, bonds })
      ).rejects.toThrow("crash");
      const receipt = moves(db).find((doc) => doc._id === couponBatchKey("US", turn));
      expect(receipt?.status).toBe("partial");
      expect((receipt as unknown as { legs: { applied: boolean }[] }).legs).toEqual([
        expect.objectContaining({ applied: false }),
        expect.objectContaining({ applied: false }),
      ]);
    };

    it("keeps claims owed when a resumed batch is refused by its Treasury guard", async () => {
      const db = world(1_000_000);
      const bonds = floatBonds(4, "6500000000000000000046");
      await unstartedBatch(db, bonds, 12);
      const claims = openClaims(db);
      expect(claims).toHaveLength(4);

      // Cash drained before the resume: the stored debit guard refuses.
      savedBudget(db).treasuryCashLocal = 0;
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 13,
        bonds: [],
      });
      expect(moves(db).find((doc) => doc._id === couponBatchKey("US", 12))?.status).toBe(
        "rejected"
      );
      expect(openClaims(db)).toEqual(claims);
      expect(savedBudget(db).treasuryCashLocal).toBe(0);
      expect(pool(db).cashLocal).toBe(0);

      // Once funded, the same claims pay exactly once through a fresh receipt.
      const total = claims.reduce((sum, claim) => sum + claim.amountLocal, 0);
      savedBudget(db).treasuryCashLocal = total;
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 14,
        bonds: [],
      });
      expect(openClaims(db)).toEqual([]);
      expect(savedBudget(db).treasuryCashLocal).toBe(0);
      expect(pool(db).cashLocal).toBe(total);
    });

    it("sizes new claims against Treasury cash after a resumed batch lands", async () => {
      const db = world(1_000_000);
      const bonds = floatBonds(2, "6500000000000000000047");
      await unstartedBatch(db, bonds, 12);
      const owed = openClaims(db);
      const coupon = owed[0].amountLocal;
      // Enough for the resumed batch plus exactly one of the two new claims.
      savedBudget(db).treasuryCashLocal = coupon * 3;
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 13,
        bonds,
      });
      expect(moves(db).filter((doc) => doc.status === "rejected")).toHaveLength(0);
      expect(openClaims(db)).toHaveLength(1);
      expect(savedBudget(db).treasuryCashLocal).toBe(0);
      expect(pool(db).cashLocal).toBe(coupon * 3);
    });

    it("conserves cash exactly at national-currency scale", async () => {
      const db = world(1e15);
      const bonds = floatBonds(32, "6500000000000000000045", 7_777_777_777);
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 12,
        bonds,
        anchorRate: 1_234.567,
      });
      expect(openClaims(db)).toEqual([]);
      const before = 1e15 + 0;
      expect(savedBudget(db).treasuryCashLocal + pool(db).cashLocal).toBe(before);
      expect(pool(db).lifetime.couponsIn).toBe(pool(db).cashLocal);
    });
  });

  describe("grouped fund-held and mixed payout", () => {
    const fundIds = [
      new ObjectId("650000000000000000000050"),
      new ObjectId("650000000000000000000051"),
    ];
    const mixedBonds = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        ...bond(),
        _id: new ObjectId(`6500000000000000000060${String(i).padStart(2, "0")}`),
        holders: [{ fundId: fundIds[i % 2], units: 3 }],
        publicFloat: i % 3 === 0 ? 0 : 10,
      })) as unknown as Bond[];
    const args = { anchorRate: 1.37, forexEnabled: false, corporateQuotes: new Map() };
    const fundWorld = () => {
      const db = world(0);
      db.seed(
        "indexFunds",
        fundIds.map((_id) => ({ _id, cashAnchor: 0 }))
      );
      return db;
    };
    const fundCash = (db: InMemoryDb) =>
      (db.collection("indexFunds").docs as unknown as { cashAnchor: number }[]).reduce(
        (sum, fund) => sum + fund.cashAnchor,
        0
      );
    const pool = (db: InMemoryDb) =>
      db.collection("bondMarketPools").docs[0] as unknown as {
        cashLocal: number;
        lifetime: { couponsIn: number };
      };

    // Unfunded turns freeze one claim per bond per turn, then cash arrives.
    async function backlog(db: InMemoryDb, bonds: Bond[], turns: number) {
      for (let turn = 1; turn <= turns; turn++)
        await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
          ...args,
          turn,
          bonds,
        });
      return openClaims(db);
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
      const total = () => [...counts.values()].reduce((sum, n) => sum + n, 0);
      return { db: tracked as unknown as Db, counts, total };
    }

    it("pays a fund-held and mixed backlog through one receipt and conserves cash", async () => {
      const db = fundWorld();
      const bonds = mixedBonds(6);
      const owed = await backlog(db, bonds, 5);
      expect(owed).toHaveLength(30);
      const total = owed.reduce((sum, claim) => sum + claim.amountLocal, 0);
      savedBudget(db).treasuryCashLocal = total;
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 6,
        bonds: [],
      });
      expect(openClaims(db)).toEqual([]);
      const receipts = db.collection("bankMoneyMoves").docs;
      expect(receipts.map((doc) => doc._id)).toEqual([couponBatchKey("US", 6)]);
      const legs = (receipts[0] as unknown as { legs: { collection: string }[] }).legs;
      // One Treasury debit, one pool credit and one credit per fund.
      expect(legs.map((leg) => leg.collection).sort()).toEqual(
        ["bondMarketPools", "federalBudget", "indexFunds", "indexFunds"].sort()
      );
      const paidToFunds = owed.flatMap((claim) =>
        claim.holders.filter((holder) => holder.kind === "fund")
      );
      expect(fundCash(db)).toBeCloseTo(
        paidToFunds.reduce((sum, holder) => sum + holder.amountAnchor, 0),
        9
      );
      expect(savedBudget(db).treasuryCashLocal).toBeCloseTo(0, 6);
      expect(pool(db).cashLocal + fundCash(db) * args.anchorRate).toBeCloseTo(total, 6);
      expect(pool(db).lifetime.couponsIn).toBe(pool(db).cashLocal);
    });

    it("settles a larger backlog in the same number of commands", async () => {
      const measure = async (turns: number) => {
        const db = fundWorld();
        const owed = await backlog(db, mixedBonds(6), turns);
        savedBudget(db).treasuryCashLocal = owed.reduce((sum, claim) => sum + claim.amountLocal, 0);
        const tracked = countCommands(db);
        await settleFundedSovereignCoupons(tracked.db, savedBudget(db), {
          ...args,
          turn: turns + 1,
          bonds: [],
        });
        expect(openClaims(db)).toEqual([]);
        return { claims: owed.length, commands: tracked.total() };
      };
      const small = await measure(2);
      const large = await measure(12);
      expect(large.claims).toBe(small.claims * 6);
      expect(large.commands).toBe(small.commands);
    });

    it("leaves batchable claims owed on a same-turn replay instead of paying them one by one", async () => {
      const db = fundWorld();
      const bonds = mixedBonds(3);
      const owed = await backlog(db, bonds, 2);
      savedBudget(db).treasuryCashLocal = owed[0].amountLocal;
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 3,
        bonds: [],
      });
      expect(openClaims(db)).toHaveLength(owed.length - 1);
      savedBudget(db).treasuryCashLocal = 1e9;
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 3,
        bonds: [],
      });
      expect(openClaims(db)).toHaveLength(owed.length - 1);
      expect(db.collection("bankMoneyMoves").docs.map((doc) => doc._id)).toEqual([
        couponBatchKey("US", 3),
      ]);
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        ...args,
        turn: 4,
        bonds: [],
      });
      expect(openClaims(db)).toEqual([]);
    });
  });
});

describe("bounded open-claim load", () => {
  function claimRecord(
    id: string,
    dueTurn: number,
    amountLocal: number,
    order = 0
  ): SovereignCouponClaimRecord {
    return {
      _id: id,
      budgetId: "US",
      order,
      createdAt: new Date(),
      claim: {
        id,
        bondId: bondId.toHexString(),
        dueTurn,
        countryId: "US",
        currencyCode: "USD",
        amountLocal,
        amountAnchor: amountLocal,
        anchorRate: 1,
        holders: [
          {
            kind: "character",
            id: characterId.toHexString(),
            units: 1,
            amountLocal,
            amountAnchor: amountLocal,
            currencyCode: "USD",
          },
        ],
      } as unknown as FundedSovereignCouponClaim,
    };
  }

  it("loads affordable claims, oversized open player claims, and receipt-owned claims", async () => {
    const db = world(100);
    const poolOver = claimRecord("sovereign-coupon:pool:11", 11, 500, 0);
    poolOver.claim.holders = [
      { kind: "publicFloat", amountLocal: 500, amountAnchor: 500, currencyCode: "USD" },
    ];
    db.seed("sovereignCouponClaims", [
      claimRecord("sovereign-coupon:a:10", 10, 60, 0),
      claimRecord("sovereign-coupon:a:11", 11, 500, 0),
      poolOver,
      claimRecord("sovereign-coupon:a:12", 12, 700, 0),
    ] as unknown as Array<Record<string, unknown>>);
    const owned = new Set(["sovereign-coupon:a:12"]);
    const loaded = await loadSettleableOpenSovereignCouponClaims(
      db as unknown as Db,
      "US",
      100,
      owned
    );
    expect(loaded.map((claim) => claim.id).sort()).toEqual([
      "sovereign-coupon:a:10",
      "sovereign-coupon:a:11",
      "sovereign-coupon:a:12",
    ]);
    expect(await firstOpenSovereignCouponDueTurn(db as unknown as Db, "US")).toBe(10);
    expect(await openSovereignCouponPoolCurrencies(db as unknown as Db, "US")).toEqual(["USD"]);
  });

  it("caps the oldest claims but always loads player and receipt-owned claims", async () => {
    const db = world(100);
    const synthetic = (id: string, dueTurn: number) => {
      const record = claimRecord(id, dueTurn, 10);
      record.claim.holders = [
        { ...record.claim.holders[0], kind: "publicFloat", id: undefined },
      ] as unknown as FundedSovereignCouponClaim["holders"];
      return record;
    };
    db.seed("sovereignCouponClaims", [
      synthetic("sovereign-coupon:s:1", 1),
      synthetic("sovereign-coupon:s:2", 2),
      synthetic("sovereign-coupon:s:3", 3),
      claimRecord("sovereign-coupon:p:9", 9, 10),
      synthetic("sovereign-coupon:s:8", 8),
    ] as unknown as Array<Record<string, unknown>>);
    const loaded = await loadCappedSettleableOpenSovereignCouponClaims(
      db as unknown as Db,
      "US",
      1_000,
      new Set(["sovereign-coupon:s:8"]),
      2
    );
    expect(loaded.map((claim) => claim.id)).toEqual([
      "sovereign-coupon:s:1",
      "sovereign-coupon:s:2",
      "sovereign-coupon:s:8",
      "sovereign-coupon:p:9",
    ]);
  });

  it("leaves an unaffordable claim open identically under the full and bounded load", async () => {
    const run = async (bounded: boolean) => {
      const db = world(1_000);
      db.seed("sovereignCouponClaims", [
        claimRecord("sovereign-coupon:a:11", 11, 1_000_000),
      ] as unknown as Array<Record<string, unknown>>);
      await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
        turn: 12,
        bonds: [bond()],
        anchorRate: 1,
        forexEnabled: false,
        corporateQuotes: new Map(),
        ...(bounded
          ? { priorPayouts: await loadSovereignCouponPriorPayouts(db as unknown as Db, 12) }
          : {}),
      });
      return {
        cash: savedBudget(db).treasuryCashLocal,
        claimIds: openClaims(db)
          .map((claim) => claim.id)
          .sort(),
      };
    };
    expect(await run(true)).toEqual(await run(false));
  });

  it("reads unfinished per-claim payouts and current-turn replays", async () => {
    const db = world(100);
    db.seed("bankMoneyMoves", [
      {
        _id: "sovereign-coupon:a:10:attempt:12",
        status: "applied",
        turn: 12,
        kind: "sovereign_coupon_funded_payout",
        projectionsCompletedAt: new Date(),
      },
      { _id: "sovereign-coupon:a:11:attempt:11", status: "partial", turn: 11 },
      {
        _id: "sovereign-coupon:a:9:attempt:9",
        status: "applied",
        turn: 9,
        projections: [{ collection: "sovereignCouponClaims" }],
      },
      {
        _id: "sovereign-coupon:a:8:attempt:8",
        status: "applied",
        turn: 8,
        projectionsCompletedAt: new Date(),
      },
      { _id: "sovereign-coupon-batch:US:12", status: "applied" },
      { _id: "sovereign-coupon:a:10:attempt:13", status: "rejected" },
      { _id: "other:1", status: "applied" },
    ]);
    const priors = await loadSovereignCouponPriorPayouts(db as unknown as Db, 12);
    expect(priors.map((row) => row._id).sort()).toEqual([
      "sovereign-coupon:a:10:attempt:12",
      "sovereign-coupon:a:11:attempt:11",
      "sovereign-coupon:a:9:attempt:9",
    ]);
  });
});

describe("coupon payee lock keys", () => {
  const firstPayeeId = new ObjectId("650000000000000000000021");
  const secondPayeeId = new ObjectId("650000000000000000000022");
  const arrearsPayeeId = new ObjectId("650000000000000000000023");

  function seededClaim(input: {
    id: string;
    dueTurn: number;
    amountLocal: number;
    holderId: ObjectId;
  }): SovereignCouponClaimRecord {
    return {
      _id: input.id,
      budgetId: "US",
      order: 0,
      createdAt: new Date(),
      claim: {
        id: input.id,
        bondId: bondId.toHexString(),
        dueTurn: input.dueTurn,
        countryId: "US",
        currencyCode: "USD",
        amountLocal: input.amountLocal,
        anchorRate: 1,
        holders: [
          {
            kind: "character",
            id: input.holderId.toHexString(),
            amountLocal: input.amountLocal,
            amountAnchor: input.amountLocal,
            currencyCode: "USD",
            personalBalancePath: "cashOnHand",
          },
        ],
      } as unknown as FundedSovereignCouponClaim,
    };
  }

  function characterCash(db: InMemoryDb, id: ObjectId): number {
    const row = db
      .collection("characters")
      .docs.find((doc) => String(doc._id) === id.toHexString()) as
      { cashOnHand?: number } | undefined;
    return row?.cashOnHand ?? 0;
  }

  function snapshot(db: InMemoryDb): Map<string, Map<string, string>> {
    const out = new Map<string, Map<string, string>>();
    for (const [name, collection] of db.collections)
      out.set(name, new Map(collection.docs.map((doc) => [String(doc._id), JSON.stringify(doc)])));
    return out;
  }

  function writtenKeys(
    before: Map<string, Map<string, string>>,
    after: Map<string, Map<string, string>>
  ): string[] {
    const keys: string[] = [];
    for (const [name, docs] of after) {
      const previous = before.get(name) ?? new Map<string, string>();
      for (const [id, body] of docs) if (previous.get(id) !== body) keys.push(`${name}:${id}`);
    }
    return keys;
  }

  it("locks payees of affordable claims and oversized player claims, but skips oversized synthetic claims", async () => {
    const db = world(5_000);
    const fundId = new ObjectId("650000000000000000000024");
    db.seed("sovereignCouponClaims", [
      seededClaim({
        id: "sovereign-coupon:c:8",
        dueTurn: 8,
        amountLocal: 4_000,
        holderId: firstPayeeId,
      }),
      seededClaim({
        id: "sovereign-coupon:c:9",
        dueTurn: 9,
        amountLocal: 9_000,
        holderId: arrearsPayeeId,
      }),
      {
        _id: "sovereign-coupon:f:9",
        budgetId: "US",
        order: 1,
        createdAt: new Date(),
        claim: {
          id: "sovereign-coupon:f:9",
          bondId: bondId.toHexString(),
          dueTurn: 9,
          countryId: "US",
          currencyCode: "USD",
          amountLocal: 9_000,
          anchorRate: 1,
          holders: [
            { kind: "fund", id: fundId.toHexString(), amountLocal: 9_000, amountAnchor: 9_000 },
          ],
        },
      },
    ] as unknown as Array<Record<string, unknown>>);

    const keys = await settleableSovereignCouponHolderKeys(
      db as unknown as Db,
      new Map([["US", 5_000]]),
      []
    );
    expect([...(keys.get("US") ?? [])].sort()).toEqual(
      [
        `characters:${firstPayeeId.toHexString()}`,
        `characters:${arrearsPayeeId.toHexString()}`,
      ].sort()
    );

    // A Treasury with nothing to spend settles nothing, so it holds no payee
    // lock and no longer serialises the lanes of every country it shares one
    // with.
    const empty = await settleableSovereignCouponHolderKeys(
      db as unknown as Db,
      new Map([["US", 0]]),
      []
    );
    expect(empty.has("US")).toBe(false);
  });

  it("keeps the payee lock of a claim a partial receipt still owns", async () => {
    const db = world(0);
    const claim = seededClaim({
      id: "sovereign-coupon:c:10",
      dueTurn: 10,
      amountLocal: 50_000,
      holderId: arrearsPayeeId,
    });
    db.seed("sovereignCouponClaims", [claim] as unknown as Array<Record<string, unknown>>);

    const keys = await settleableSovereignCouponHolderKeys(
      db as unknown as Db,
      new Map([["US", 0]]),
      [claim._id]
    );
    expect([...(keys.get("US") ?? [])]).toEqual([`characters:${arrearsPayeeId.toHexString()}`]);
  });

  it("keeps the payees of a grouped receipt that never landed", async () => {
    const db = world(0);
    const claim = seededClaim({
      id: "sovereign-coupon:c:11",
      dueTurn: 11,
      amountLocal: 50_000,
      holderId: arrearsPayeeId,
    });
    db.seed("sovereignCouponClaims", [claim] as unknown as Array<Record<string, unknown>>);
    db.seed("bankMoneyMoves", [
      {
        _id: couponBatchKey("US", 11),
        status: "partial",
        event: { kind: "monetary.executed", meta: { claimIds: claim._id, claims: 1 } },
      },
      {
        _id: couponBatchKey("US", 10),
        status: "applied",
        projectionsCompletedAt: new Date(),
        event: { kind: "monetary.executed", meta: { claimIds: claim._id, claims: 1 } },
      },
    ]);

    expect(await unfinishedSovereignCouponBatchClaimIds(db as unknown as Db)).toEqual([claim._id]);
    const keys = await settleableSovereignCouponHolderKeys(
      db as unknown as Db,
      new Map([["US", 0]]),
      [claim._id]
    );
    expect([...(keys.get("US") ?? [])]).toEqual([`characters:${arrearsPayeeId.toHexString()}`]);
  });

  it("locks a superset of the documents it writes and pays in due order", async () => {
    const db = world(1_000);
    db.seed("characters", [
      { _id: firstPayeeId, cashOnHand: 0 },
      { _id: secondPayeeId, cashOnHand: 0 },
      { _id: arrearsPayeeId, cashOnHand: 0 },
    ]);
    db.seed("sovereignCouponClaims", [
      seededClaim({
        id: "sovereign-coupon:c:9",
        dueTurn: 9,
        amountLocal: 200,
        holderId: secondPayeeId,
      }),
      seededClaim({
        id: "sovereign-coupon:c:8",
        dueTurn: 8,
        amountLocal: 300,
        holderId: firstPayeeId,
      }),
      seededClaim({
        id: "sovereign-coupon:c:10",
        dueTurn: 10,
        amountLocal: 50_000,
        holderId: arrearsPayeeId,
      }),
    ] as unknown as Array<Record<string, unknown>>);

    // Same key set the phase holds while it settles: the settleable claims plus
    // the budget, its bond pool and the bank-claim key.
    const locked = new Set<string>([
      ...((
        await settleableSovereignCouponHolderKeys(db as unknown as Db, new Map([["US", 1_000]]), [])
      ).get("US") ?? []),
      "federalBudget:US",
      "bondMarketPools:USD",
    ]);
    const before = snapshot(db);

    await settleFundedSovereignCoupons(db as unknown as Db, savedBudget(db), {
      turn: 12,
      bonds: [],
      anchorRate: 1,
      forexEnabled: false,
      corporateQuotes: new Map(),
      priorPayouts: [],
    });

    expect(savedBudget(db).treasuryCashLocal).toBe(0);
    expect(characterCash(db, firstPayeeId)).toBe(300);
    expect(characterCash(db, secondPayeeId)).toBe(200);
    expect(characterCash(db, arrearsPayeeId)).toBe(500);
    const batch = db
      .collection("bankMoneyMoves")
      .docs.find((doc) => doc._id === couponBatchKey("US", 12)) as {
      event?: { meta?: { claimIds?: string } };
    };
    expect(batch.event?.meta?.claimIds).toBe("sovereign-coupon:c:8,sovereign-coupon:c:9");

    // Receipts and claim records are per budget by construction, so the lock
    // set only has to cover the money documents.
    const moneyWrites = writtenKeys(before, snapshot(db)).filter(
      (key) =>
        !key.startsWith("bankMoneyMoves:") &&
        !key.startsWith("sovereignCouponClaims:") &&
        !key.startsWith("ledgerEntries:")
    );
    expect(moneyWrites.sort()).toEqual([
      "characters:650000000000000000000021",
      "characters:650000000000000000000022",
      "characters:650000000000000000000023",
      "federalBudget:US",
    ]);
    for (const key of moneyWrites) expect(locked.has(key)).toBe(true);
  });
});

describe("player-first priority and partial arrears paydowns", () => {
  const corpId = new ObjectId("650000000000000000000081");
  const fundId = new ObjectId("650000000000000000000082");

  function turkeyWorld(treasuryCashLocal: number): InMemoryDb {
    const db = createInMemoryDb();
    db.seed("federalBudget", [
      {
        _id: "TR",
        countryId: "TR",
        treasuryBalance: 0,
        treasuryCashLocal,
        sovereignCouponFrozenThrough: { "btr-corp": 10, "btr-pool": 501 },
      },
    ]);
    db.seed("corporations", [
      { _id: corpId, countryId: "US", liquidCurrencyCode: "USD", liquidCapital: 0 },
    ]);
    db.seed("indexFunds", [{ _id: fundId, cashAnchor: 0 }]);
    db.seed("bondMarketPools", [{ _id: "TRY", cashLocal: 0, lifetime: { couponsIn: 0 } }]);
    return db;
  }

  function trCorpClaim(
    dueTurn: number,
    amountLocal: number,
    fundShare = 0
  ): SovereignCouponClaimRecord {
    const rate = 40;
    const usdPerAnchor = 0.8;
    const id = `sovereign-coupon:tr-corp:${dueTurn}`;
    const corpLocal = amountLocal * (1 - fundShare);
    const fundLocal = amountLocal * fundShare;
    const holders: FundedSovereignCouponClaim["holders"] = [
      {
        kind: "corporation",
        id: corpId.toHexString(),
        amountLocal: corpLocal,
        amountAnchor: corpLocal / rate,
        currencyCode: "TRY",
        payeeCurrencyCode: "USD",
        payeeLocalPerAnchor: usdPerAnchor,
        payeeCountryId: "US",
        payeeCurrencyFieldPresent: true,
        payeeCurrencyFieldValue: "USD",
        payeeCurrencyUsesCountryFallback: false,
      },
    ];
    if (fundLocal > 0) {
      holders.push({
        kind: "fund",
        id: fundId.toHexString(),
        amountLocal: fundLocal,
        amountAnchor: fundLocal / rate,
      });
    }
    return {
      _id: id,
      budgetId: "TR",
      order: 1,
      createdAt: new Date(),
      claim: {
        id,
        bondId: "tr-corp",
        dueTurn,
        countryId: "TR",
        currencyCode: "TRY",
        amountLocal,
        anchorRate: rate,
        holders,
      },
    };
  }

  function trPoolClaim(dueTurn: number, amountLocal: number): SovereignCouponClaimRecord {
    const rate = 40;
    const id = `sovereign-coupon:tr-pool:${dueTurn}`;
    return {
      _id: id,
      budgetId: "TR",
      order: 0,
      createdAt: new Date(),
      claim: {
        id,
        bondId: "tr-pool",
        dueTurn,
        countryId: "TR",
        currencyCode: "TRY",
        amountLocal,
        anchorRate: rate,
        holders: [
          {
            kind: "publicFloat",
            amountLocal,
            amountAnchor: amountLocal / rate,
            currencyCode: "TRY",
          },
        ],
      },
    };
  }

  it("pays player corporate arrears ahead of older synthetic bond-pool arrears and blocks synthetic drain while player arrears remain", async () => {
    const db = turkeyWorld(200_000);
    db.seed("sovereignCouponClaims", [
      trPoolClaim(500, 150_000),
      trPoolClaim(501, 20_000),
      trCorpClaim(570, 160_000),
      trCorpClaim(571, 160_000),
    ] as unknown as Array<Record<string, unknown>>);

    const budget = db.collection("federalBudget").docs[0] as unknown as FederalBudget & {
      treasuryCashLocal: number;
    };
    // fiscalScale is omitted (stage 0, matching live worlds).
    await settleFundedSovereignCoupons(db as unknown as Db, budget, {
      turn: 972,
      bonds: [],
      anchorRate: 40,
      forexEnabled: true,
      corporateQuotes: new Map(),
      priorPayouts: await loadSovereignCouponPriorPayouts(db as unknown as Db, 972),
    });

    // 160k paid dueTurn 570 in full, and the remaining 40k partially paid
    // dueTurn 571. Older synthetic bond-pool claims got zero while player
    // arrears remained unpaid.
    expect(budget.treasuryCashLocal).toBeCloseTo(0, 6);
    expect(db.collection("bondMarketPools").docs[0].cashLocal).toBe(0);
    // 200,000 TRY / 40 * 0.8 USD = 4,000 USD credited to the corporation.
    expect(
      (db.collection("corporations").docs[0] as { liquidCapital: number }).liquidCapital
    ).toBeCloseTo(4_000, 6);
    const records = db.collection("sovereignCouponClaims")
      .docs as unknown as SovereignCouponClaimRecord[];
    expect(records.find((row) => row._id === "sovereign-coupon:tr-corp:570")?.settledTurn).toBe(
      972
    );
    expect(records.find((row) => row._id === "sovereign-coupon:tr-corp:571")).toMatchObject({
      paidLocal: 40_000,
      lastPartialTurn: 972,
      lastPartialAmountLocal: 40_000,
    });
    expect(
      records.find((row) => row._id === "sovereign-coupon:tr-corp:571")?.settledTurn
    ).toBeUndefined();

    // Next turn arrives with 250k: finishes the remaining 120k of dueTurn 571,
    // leaving 130k which pays the 20k synthetic claim (150k is still > 130k).
    budget.treasuryCashLocal = 250_000;
    await settleFundedSovereignCoupons(db as unknown as Db, budget, {
      turn: 973,
      bonds: [],
      anchorRate: 40,
      forexEnabled: true,
      corporateQuotes: new Map(),
      priorPayouts: await loadSovereignCouponPriorPayouts(db as unknown as Db, 973),
    });

    // Corporation now has 100% of both 160k claims: 320,000 / 40 * 0.8 = 6,400 USD.
    expect(
      (db.collection("corporations").docs[0] as { liquidCapital: number }).liquidCapital
    ).toBeCloseTo(6_400, 6);
    // Once all player claims are settled, the 20k pool claim settles cleanly.
    expect(db.collection("bondMarketPools").docs[0].cashLocal).toBeCloseTo(20_000, 6);
    expect(budget.treasuryCashLocal).toBeCloseTo(110_000, 6);
    expect(openClaims(db).map((row) => row.id)).toEqual(["sovereign-coupon:tr-pool:500"]);
  });

  it("pays down an oversized mixed-holder claim across multiple turns, stays idempotent on same-turn replay, and conserves cash", async () => {
    const db = turkeyWorld(250);
    db.seed("sovereignCouponClaims", [trCorpClaim(10, 1_000, 0.2)] as unknown as Array<
      Record<string, unknown>
    >);

    const budget = db.collection("federalBudget").docs[0] as unknown as FederalBudget & {
      treasuryCashLocal: number;
    };
    const settleTurn = (turn: number) =>
      settleFundedSovereignCoupons(db as unknown as Db, budget, {
        turn,
        bonds: [],
        anchorRate: 40,
        forexEnabled: true,
        corporateQuotes: new Map(),
      });

    // Turn 12: pays 250 / 1000 (25%).
    await settleTurn(12);
    expect(budget.treasuryCashLocal).toBeCloseTo(0, 6);
    expect(
      (db.collection("corporations").docs[0] as { liquidCapital: number }).liquidCapital
    ).toBeCloseTo(4, 8);
    expect((db.collection("indexFunds").docs[0] as { cashAnchor: number }).cashAnchor).toBeCloseTo(
      1.25,
      8
    );

    // Same-turn replay with fresh cash must NOT pay a second installment on turn 12.
    budget.treasuryCashLocal = 350;
    await settleTurn(12);
    expect(budget.treasuryCashLocal).toBeCloseTo(350, 6);
    expect(
      (db.collection("corporations").docs[0] as { liquidCapital: number }).liquidCapital
    ).toBeCloseTo(4, 8);

    // Turn 13: pays 350 / 1000 (cumulative 600 / 1000).
    await settleTurn(13);
    expect(budget.treasuryCashLocal).toBeCloseTo(0, 6);
    expect(
      (db.collection("corporations").docs[0] as { liquidCapital: number }).liquidCapital
    ).toBeCloseTo(9.6, 8);
    expect((db.collection("indexFunds").docs[0] as { cashAnchor: number }).cashAnchor).toBeCloseTo(
      3,
      8
    );

    // Turn 14: arrives with 1,000 cash -> pays only the remaining 400 and closes the claim.
    budget.treasuryCashLocal = 1_000;
    await settleTurn(14);
    expect(budget.treasuryCashLocal).toBeCloseTo(600, 6);
    expect(
      (db.collection("corporations").docs[0] as { liquidCapital: number }).liquidCapital
    ).toBeCloseTo(16, 8);
    expect((db.collection("indexFunds").docs[0] as { cashAnchor: number }).cashAnchor).toBeCloseTo(
      5,
      8
    );
    expect(openClaims(db)).toEqual([]);
  });

  it("resumes a crashed partial paydown without double-crediting and finishes remaining balance on the next turn", async () => {
    const db = turkeyWorld(300);
    db.seed("sovereignCouponClaims", [trCorpClaim(10, 1_000, 0)] as unknown as Array<
      Record<string, unknown>
    >);

    const budget = db.collection("federalBudget").docs[0] as unknown as FederalBudget & {
      treasuryCashLocal: number;
    };
    const crash = withInjectedCrash(db, {
      collection: "corporations",
      op: "updateOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(
      settleFundedSovereignCoupons(crash.db, budget, {
        turn: 12,
        bonds: [],
        anchorRate: 40,
        forexEnabled: true,
        corporateQuotes: new Map(),
      })
    ).rejects.toThrow("crash");

    // Turn 13 resumes Turn 12's partial receipt and records paidLocal = 300 without double paying.
    budget.treasuryCashLocal = 700;
    await settleFundedSovereignCoupons(db as unknown as Db, budget, {
      turn: 13,
      bonds: [],
      anchorRate: 40,
      forexEnabled: true,
      corporateQuotes: new Map(),
      priorPayouts: await loadSovereignCouponPriorPayouts(db as unknown as Db, 13),
    });
    expect(
      (db.collection("corporations").docs[0] as { liquidCapital: number }).liquidCapital
    ).toBeCloseTo(6, 8);
    expect(budget.treasuryCashLocal).toBeCloseTo(700, 6);

    // Turn 14 settles the remaining 700 and retires the claim cleanly.
    await settleFundedSovereignCoupons(db as unknown as Db, budget, {
      turn: 14,
      bonds: [],
      anchorRate: 40,
      forexEnabled: true,
      corporateQuotes: new Map(),
      priorPayouts: await loadSovereignCouponPriorPayouts(db as unknown as Db, 14),
    });
    expect(
      (db.collection("corporations").docs[0] as { liquidCapital: number }).liquidCapital
    ).toBeCloseTo(20, 8);
    expect(budget.treasuryCashLocal).toBeCloseTo(0, 6);
    expect(openClaims(db)).toEqual([]);
  });
});
