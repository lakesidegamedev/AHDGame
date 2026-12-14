import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import type { Bond } from "@/lib/db/types/bond";
import type { FederalBudget, FundedSovereignCouponClaim } from "@/lib/db/types/budget";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { perTurnCouponPayment } from "@/lib/constants/bonds";
import { unbookedSovereignAssetIncome } from "@/lib/banking/rules/sovereignClaims";
import {
  groupSovereignCouponClaims,
  type SovereignCouponCorporationQuote,
} from "./rules/sovereignCoupons";
import {
  freezeDueSovereignCouponClaimSet,
  settleFundedSovereignCoupons,
  type SovereignCouponClaimRecord,
} from "./fundedSovereignCoupons";
import {
  loadCouponTargetReadiness,
  planSovereignCouponWaveBudget,
  settleSovereignCouponWave,
} from "./sovereignCouponBatchPayout";
import { loadCouponCashWitnessContext } from "./fundedCouponPayeeWitness";
import { processTreasuryTurn } from "@/lib/turn/treasuryTurn";
import { createSovereignMaturityPlanner } from "@/lib/turn/bondTurnSovereignPlan";
import { getDb } from "@/lib/mongodb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

function openClaims(db: InMemoryDb): FundedSovereignCouponClaim[] {
  return (db.collection("sovereignCouponClaims").docs as unknown as SovereignCouponClaimRecord[])
    .filter((row) => row.settledTurn === undefined)
    .map((row) => row.claim);
}

function makeQuote(
  id: ObjectId,
  overrides: Partial<SovereignCouponCorporationQuote> = {}
): SovereignCouponCorporationQuote {
  return {
    id: id.toHexString(),
    countryId: "US",
    currencyCode: "USD",
    localPerAnchor: 1,
    currencyFieldPresent: true,
    currencyFieldValue: "USD",
    currencyUsesCountryFallback: false,
    ...overrides,
  };
}

describe("funded sovereign coupons — bank prop-book holders", () => {
  it("freezes bankPropBook holders separately from ordinary corporate holdings and falls back when charter is inactive", () => {
    const bankId = new ObjectId("650000000000000000000101");
    const corpId = new ObjectId("650000000000000000000102");
    const bondA = {
      _id: new ObjectId("650000000000000000000201"),
      issuerType: "sovereign",
      countryId: "US",
      currencyCode: "USD",
      couponRate: 4.8,
      publicFloat: 0,
      holders: [{ corporationId: bankId, units: 10, bankPropBook: true }],
      defaulted: false,
      matured: false,
    } as unknown as Bond;
    const bondB = {
      _id: new ObjectId("650000000000000000000202"),
      issuerType: "sovereign",
      countryId: "US",
      currencyCode: "USD",
      couponRate: 4.8,
      publicFloat: 0,
      holders: [{ corporationId: bankId, units: 5 }],
      defaulted: false,
      matured: false,
    } as unknown as Bond;
    const bondInactive = {
      _id: new ObjectId("650000000000000000000203"),
      issuerType: "sovereign",
      countryId: "US",
      currencyCode: "USD",
      couponRate: 4.8,
      publicFloat: 0,
      holders: [{ corporationId: corpId, units: 4, bankPropBook: true }],
      defaulted: false,
      matured: false,
    } as unknown as Bond;

    const corporateQuotes = new Map<string, SovereignCouponCorporationQuote>([
      [
        bankId.toHexString(),
        makeQuote(bankId, {
          currencyCode: "USD",
          localPerAnchor: 1,
          bankPropCharterActive: true,
          bankPropCurrencyCode: "CAD",
          bankPropLocalPerAnchor: 1.5,
        }),
      ],
      [
        corpId.toHexString(),
        makeQuote(corpId, {
          bankPropCharterActive: false,
        }),
      ],
    ]);

    const frozen = freezeDueSovereignCouponClaimSet({
      budgetId: "US",
      bonds: [bondA, bondB, bondInactive],
      turn: 12,
      anchorRate: 1,
      forexEnabled: true,
      corporateQuotes,
      knownClaims: new Map(),
    });

    expect(frozen.records).toHaveLength(3);
    expect(frozen.records[0]!.claim.holders[0]).toMatchObject({
      kind: "corporation",
      id: bankId.toHexString(),
      payeeCurrencyCode: "CAD",
      payeeLocalPerAnchor: 1.5,
      bankPropBook: true,
    });
    expect(frozen.records[1]!.claim.holders[0]!.bankPropBook).toBeUndefined();
    expect(frozen.records[2]!.claim.holders[0]!.bankPropBook).toBeUndefined();

    // Grouped accrual keeps the bank's prop-book leg separate from its ordinary leg.
    const grouped = groupSovereignCouponClaims(
      "US",
      frozen.records.slice(0, 2).map((row) => row.claim)
    );
    expect(grouped).toHaveLength(1);
    expect(grouped[0]!.claim.holders).toHaveLength(2);
    expect(grouped[0]!.claim.holders.filter((h) => h.bankPropBook === true)).toHaveLength(1);
  });

  it("credits bankCharter.cashReserves and increments sovereignCouponIncomePaidLifetime on single-claim and batched payouts", async () => {
    const bankId = new ObjectId("650000000000000000000111");
    const ordinaryCorpId = new ObjectId("650000000000000000000112");
    const bondId = new ObjectId("650000000000000000000211");
    const db = createInMemoryDb();
    db.seed("federalBudget", [
      { _id: "US", countryId: "US", treasuryBalance: 0, treasuryCashLocal: 1_000 },
    ]);
    db.seed("bondMarketPools", [{ _id: "USD", cashLocal: 0, lifetime: { couponsIn: 0 } }]);
    db.seed("corporations", [
      {
        _id: bankId,
        countryId: "US",
        liquidCurrencyCode: "USD",
        liquidCapital: 25,
        bankCharter: {
          type: "investment",
          status: "active",
          currency: "USD",
          charteredTurn: 1,
          cashReserves: 100,
          sovereignCouponIncomePaidLifetime: 0,
          sovereignCouponIncomeBookedLifetime: 0,
        },
      },
      {
        _id: ordinaryCorpId,
        countryId: "US",
        liquidCurrencyCode: "USD",
        liquidCapital: 10,
      },
    ]);

    const sovereignBond = {
      _id: bondId,
      issuerType: "sovereign",
      countryId: "US",
      currencyCode: "USD",
      couponRate: 4.8,
      publicFloat: 0,
      holders: [
        { corporationId: bankId, units: 10, bankPropBook: true },
        { corporationId: ordinaryCorpId, units: 5 },
      ],
      defaulted: false,
      matured: false,
    } as unknown as Bond;

    const corporateQuotes = new Map<string, SovereignCouponCorporationQuote>([
      [
        bankId.toHexString(),
        makeQuote(bankId, {
          bankPropCharterActive: true,
          bankPropCurrencyCode: "USD",
          bankPropLocalPerAnchor: 1,
        }),
      ],
      [ordinaryCorpId.toHexString(), makeQuote(ordinaryCorpId)],
    ]);

    const perUnit = perTurnCouponPayment(4.8, BOND_UNIT_FACE_VALUE);
    const bankCoupon = perUnit * 10;
    const corpCoupon = perUnit * 5;

    // 1. Single-claim payout (non-prepared)
    await settleFundedSovereignCoupons(
      db as unknown as Db,
      db.collection("federalBudget").docs[0] as unknown as FederalBudget,
      {
        turn: 12,
        bonds: [sovereignBond],
        anchorRate: 1,
        forexEnabled: true,
        corporateQuotes,
      }
    );

    expect(openClaims(db)).toEqual([]);
    const bankAfterSingle = db.collection("corporations").docs[0] as unknown as Corporation;
    const corpAfterSingle = db.collection("corporations").docs[1] as unknown as Corporation;
    expect(bankAfterSingle.liquidCapital).toBe(25);
    expect(bankAfterSingle.bankCharter!.cashReserves).toBeCloseTo(100 + bankCoupon, 8);
    expect(bankAfterSingle.bankCharter!.sovereignCouponIncomePaidLifetime).toBeCloseTo(
      bankCoupon,
      8
    );
    expect(corpAfterSingle.liquidCapital).toBeCloseTo(10 + corpCoupon, 8);

    const unbooked = unbookedSovereignAssetIncome(bankAfterSingle.bankCharter!);
    expect(unbooked.couponIncome).toBeCloseTo(bankCoupon, 8);

    // 2. Batched payout across two turns (fiscalScale triggers batchPayoutTransition)
    const budget = db.collection("federalBudget").docs[0] as unknown as FederalBudget & {
      treasuryCashLocal: number;
    };
    budget.treasuryCashLocal = 0;
    await settleFundedSovereignCoupons(db as unknown as Db, budget, {
      turn: 13,
      bonds: [sovereignBond],
      anchorRate: 1,
      forexEnabled: true,
      corporateQuotes,
    });
    await settleFundedSovereignCoupons(db as unknown as Db, budget, {
      turn: 14,
      bonds: [sovereignBond],
      anchorRate: 1,
      forexEnabled: true,
      corporateQuotes,
    });
    expect(openClaims(db)).toHaveLength(2);

    budget.treasuryCashLocal = 1_000;
    await settleFundedSovereignCoupons(db as unknown as Db, budget, {
      turn: 15,
      bonds: [],
      anchorRate: 1,
      forexEnabled: true,
      corporateQuotes: new Map(),
      fiscalScale: 1,
      claimLoadLimit: 10,
    });

    expect(openClaims(db)).toEqual([]);
    const bankAfterBatch = db.collection("corporations").docs[0] as unknown as Corporation;
    const corpAfterBatch = db.collection("corporations").docs[1] as unknown as Corporation;
    expect(bankAfterBatch.liquidCapital).toBe(25);
    expect(bankAfterBatch.bankCharter!.cashReserves).toBeCloseTo(100 + 3 * bankCoupon, 8);
    expect(bankAfterBatch.bankCharter!.sovereignCouponIncomePaidLifetime).toBeCloseTo(
      3 * bankCoupon,
      8
    );
    expect(corpAfterBatch.liquidCapital).toBeCloseTo(10 + 3 * corpCoupon, 8);
  });

  it("defers payment when bankCharter is inactive and credits reserves in settleSovereignCouponWave", async () => {
    const bankId = new ObjectId("650000000000000000000121");
    const bondId = new ObjectId("650000000000000000000221");
    const { db, memory } = createTransactionalMemoryDb();
    memory.seed("federalBudget", [
      { _id: "US", countryId: "US", treasuryBalance: 0, treasuryCashLocal: 1_000 },
    ]);
    memory.seed("exchangeRates", [{ currencyCode: "USD", rate: 1 }]);
    memory.seed("bondMarketPools", [{ _id: "USD", cashLocal: 0, lifetime: { couponsIn: 0 } }]);
    memory.seed("corporations", [
      {
        _id: bankId,
        countryId: "US",
        liquidCurrencyCode: "USD",
        liquidCapital: 0,
        bankCharter: {
          type: "investment",
          status: "revoked",
          currency: "USD",
          charteredTurn: 1,
          cashReserves: 50,
          sovereignCouponIncomePaidLifetime: 0,
        },
      },
    ]);

    const perUnit = perTurnCouponPayment(4.8, BOND_UNIT_FACE_VALUE);
    const claim: FundedSovereignCouponClaim = {
      id: `sovereign-coupon:${bondId.toHexString()}:12`,
      bondId: bondId.toHexString(),
      dueTurn: 12,
      countryId: "US",
      currencyCode: "USD",
      amountLocal: perUnit * 10,
      anchorRate: 1,
      holders: [
        {
          kind: "corporation",
          id: bankId.toHexString(),
          amountLocal: perUnit * 10,
          amountAnchor: perUnit * 10,
          currencyCode: "USD",
          payeeCurrencyCode: "USD",
          payeeLocalPerAnchor: 1,
          bankPropBook: true,
        },
      ],
    };
    memory.seed("sovereignCouponClaims", [{ _id: claim.id, budgetId: "US", claim }]);

    const notReady = await loadCouponTargetReadiness(db, [claim]);
    expect(notReady.has(claim.id)).toBe(false);

    (memory.collection("corporations").docs[0] as unknown as Corporation).bankCharter!.status =
      "active";
    const ready = await loadCouponTargetReadiness(db, [claim]);
    expect(ready.has(claim.id)).toBe(true);

    const witness = await loadCouponCashWitnessContext(db);
    const prepared = {
      cashBound: 1_000,
      priorMoves: [],
      batches: [],
      claims: [claim],
      fresh: [],
      readyClaimIds: ready,
      skipped: false,
    };
    const planned = planSovereignCouponWaveBudget("US", prepared, 1_000, 1, 12, undefined, witness);
    expect(planned).toBeDefined();
    const ok = await settleSovereignCouponWave(db, 12, [planned!], witness);
    expect(ok).toBe(true);

    const bank = memory.collection("corporations").docs[0] as unknown as Corporation;
    expect(bank.liquidCapital).toBe(0);
    expect(bank.bankCharter!.cashReserves).toBeCloseTo(50 + perUnit * 10, 8);
    expect(bank.bankCharter!.sovereignCouponIncomePaidLifetime).toBeCloseTo(perUnit * 10, 8);
  });

  it("pays sovereign bankPropBook coupons through processTreasuryTurn when treasuryCashLedgerEnabled is true (including FX)", async () => {
    const db = createInMemoryDb();
    const bankId = new ObjectId("650000000000000000000131");
    const ordinaryCorpId = new ObjectId("650000000000000000000132");
    const jpBondId = new ObjectId("650000000000000000000231");

    db.seed("gameConfig", [
      {
        _id: "default",
        ledgerShadow: true,
        privateBankingEnabled: true,
        treasuryCashLedgerEnabled: true,
      },
    ]);
    db.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
    db.seed("exchangeRates", [
      { _id: "USD", currencyCode: "USD", rate: 1 },
      { _id: "JPY", currencyCode: "JPY", rate: 100 },
    ]);
    db.seed("federalBudget", [
      {
        _id: "JP",
        countryId: "JP",
        currencyCode: "JPY",
        gdp: 4_800_000,
        revenue: { total: 4_800_000 },
        spending: { total: 2_400_000, debtInterest: 0 },
        debt: { principal: 0, interestRate: 0 },
        treasuryBalance: 0,
        treasuryCashLocal: 100_000,
      },
    ]);
    db.seed("bondMarketPools", [{ _id: "JPY", cashLocal: 0, lifetime: { couponsIn: 0 } }]);
    db.seed("corporations", [
      {
        _id: bankId,
        countryId: "US",
        liquidCurrencyCode: "USD",
        liquidCapital: 0,
        bankCharter: {
          type: "investment",
          status: "active",
          currency: "USD",
          charteredTurn: 1,
          cashReserves: 200,
          sovereignCouponIncomePaidLifetime: 0,
          sovereignCouponIncomeBookedLifetime: 0,
        },
      },
      {
        _id: ordinaryCorpId,
        countryId: "US",
        liquidCurrencyCode: "USD",
        liquidCapital: 0,
      },
    ]);
    db.seed("bonds", [
      {
        _id: jpBondId,
        issuerType: "sovereign",
        countryId: "JP",
        currencyCode: "JPY",
        couponRate: 4.8,
        maturityTurn: 200,
        matured: false,
        defaulted: false,
        publicFloat: 50,
        holders: [
          { corporationId: bankId, units: 100, bankPropBook: true },
          { corporationId: ordinaryCorpId, units: 50 },
        ],
      },
    ]);

    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    await processTreasuryTurn(10);
    await processTreasuryTurn(10);

    const perUnitJpy = perTurnCouponPayment(4.8, BOND_UNIT_FACE_VALUE);
    const expectedBankUsd = (perUnitJpy * 100) / 100;
    const expectedCorpUsd = (perUnitJpy * 50) / 100;

    const bank = db.collection("corporations").docs[0] as unknown as Corporation;
    const ordinaryCorp = db.collection("corporations").docs[1] as unknown as Corporation;

    expect(bank.liquidCapital).toBe(0);
    expect(bank.bankCharter!.cashReserves).toBeCloseTo(200 + expectedBankUsd, 8);
    expect(bank.bankCharter!.sovereignCouponIncomePaidLifetime).toBeCloseTo(expectedBankUsd, 8);
    expect(unbookedSovereignAssetIncome(bank.bankCharter!).couponIncome).toBeCloseTo(
      expectedBankUsd,
      8
    );
    expect(ordinaryCorp.liquidCapital).toBeCloseTo(expectedCorpUsd, 8);
  });

  it("routes matured sovereign bond principal for bankPropBook holders into bankCharter.cashReserves", () => {
    const bankId = new ObjectId("650000000000000000000141");
    const corpId = new ObjectId("650000000000000000000142");
    const bondId = new ObjectId("650000000000000000000241");

    const { buildSovereignMaturityPlan } = createSovereignMaturityPlanner({
      gameState: null,
      authoritativeRates: new Map([
        ["USD", 1],
        ["CAD", 1.5],
      ]),
      maturityWave: {
        rolloverCouponByCountry: new Map(),
      } as never,
      poolCashPerFaceByCountry: new Map(),
      fxByCurrency: new Map<CurrencyCode, number>([
        ["USD", 1],
        ["CAD", 1.5],
      ]),
      forexEnabled: true,
      turn: 50,
      now: new Date("2026-01-01T00:00:00Z"),
      corpMap: new Map([
        [
          bankId.toHexString(),
          {
            _id: bankId,
            countryId: "CA",
            liquidCurrencyCode: "CAD",
            bankCharter: { status: "active", currency: "CAD" },
          } as unknown as Corporation,
        ],
        [
          corpId.toHexString(),
          {
            _id: corpId,
            countryId: "US",
            liquidCurrencyCode: "USD",
          } as unknown as Corporation,
        ],
      ]),
      fundLedgerCurrency: () => null,
    });

    const plan = buildSovereignMaturityPlan({
      _id: bondId,
      issuerType: "sovereign",
      countryId: "US",
      currencyCode: "USD",
      couponRate: 4.8,
      maturityTurn: 50,
      publicFloat: 0,
      holders: [
        { corporationId: bankId, units: 10, bankPropBook: true },
        { corporationId: corpId, units: 5 },
      ],
    } as unknown as Bond);

    expect(plan).not.toBeNull();
    expect(plan!.holderLegs).toEqual([
      expect.objectContaining({
        collection: "corporations",
        filter: { _id: bankId },
        path: "bankCharter.cashReserves",
        currencyCode: "CAD",
        amount: 10 * BOND_UNIT_FACE_VALUE * 1.5,
      }),
      expect.objectContaining({
        collection: "corporations",
        filter: { _id: corpId },
        path: "liquidCapital",
        currencyCode: "USD",
        amount: 5 * BOND_UNIT_FACE_VALUE,
      }),
    ]);
    expect(plan!.maturityEntries[0]).toMatchObject({
      subjectId: bankId,
      currencyCode: "CAD",
      meta: { bankPropBook: true },
    });
  });
});
