import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { LedgerLeg } from "@/lib/ledger/types";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { Bond } from "@/lib/db/types/bond";
import {
  freezeFundedSovereignBondMaturityQuote,
  settleFundedSovereignBondMaturity,
} from "./sovereign";
import { commitSovereignPrimary, loadPrimaryAccounting } from "./sovereignPrimarySettlement";
import { loadSovereignMaturityWave } from "./sovereignMaturityWave";
import { settleSovereignBondMaturityBond } from "./sovereignMaturityBond";
import { planSovereignMaturityRefunding } from "./rules/sovereignMaturityRefunding";
import * as settlementJournal from "@/lib/banking/settlementJournal";
import { settleBankSovereignClaims } from "@/lib/banking/bankSovereignClaims";

vi.mock("@/lib/db/runRequiredTransaction", () => ({
  runRequiredTransaction: async (body: (session: unknown) => Promise<unknown>) => body({} as never),
}));

const NOW = new Date("2026-10-27T00:00:00Z");
const bankId = new ObjectId("650000000000000000000009");

function world(opts: { treasuryCash: number; poolCash?: number; stage?: number }): InMemoryDb {
  const memory = createInMemoryDb();
  memory.seed("gameConfig", [
    {
      _id: "default",
      treasuryCashLedgerEnabled: true,
      ledgerShadow: true,
      fiscalScaleStage: opts.stage,
    },
  ]);
  memory.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate: 1 }]);
  memory.seed("federalBudget", [
    {
      _id: "federal",
      countryId: "US",
      currencyCode: "USD",
      treasuryBalance: -50_000,
      treasuryCashLocal: opts.treasuryCash,
      ...(opts.stage === 3 ? { fiscalScale: { scale: 0.1 } } : {}),
      debt: { principal: 10_000, ceiling: 10_000 },
      spending: { total: 800, debtInterest: 800 },
      surplus: 0,
      revenue: { total: 100 },
      gdp: 100_000,
    },
  ]);
  memory.seed("centralBanks", [{ _id: "US", primeRate: 6 }]);
  memory.seed("bondMarketPools", [{ _id: "USD", cashLocal: opts.poolCash ?? 1_000_000 }]);
  return memory;
}

function cashHolderBond(memory: InMemoryDb) {
  const holderId = new ObjectId();
  const npcId = new ObjectId();
  memory.seed("characters", [{ _id: holderId, cashOnHand: 0 }]);
  memory.seed("npps", [{ _id: npcId, cash: 0 }]);
  const bond = {
    _id: new ObjectId(),
    corporationId: new ObjectId(),
    issuerName: "Fixture Treasury",
    issuerType: "sovereign",
    countryId: "US",
    currencyCode: "USD",
    totalIssued: 10_000,
    couponRate: 8,
    maturityTurn: 24,
    matured: false,
    defaulted: false,
    holders: [
      { characterId: holderId, units: 6 },
      { nppId: npcId, units: 4 },
    ],
    publicFloat: 0,
  } as unknown as Bond;
  memory.seed("bonds", [bond] as unknown as Record<string, unknown>[]);
  const args = {
    bond,
    turn: 30,
    dueTurn: 24,
    currencyCode: "USD" as const,
    treasuryLocalPerAnchor: 1,
    nonBankRepaymentLocal: 10_000,
    holderLegs: [
      {
        collection: "characters",
        filter: { _id: holderId },
        path: "cashOnHand",
        amount: 6_000,
        currencyCode: "USD" as const,
        localPerAnchor: 1,
        note: "Pay the character holder",
      },
      {
        collection: "npps",
        filter: { _id: npcId },
        path: "cash",
        amount: 4_000,
        currencyCode: "USD" as const,
        localPerAnchor: 1,
        note: "Pay the NPP holder",
      },
    ],
    now: NOW,
  };
  return { bond, args };
}

function principal(memory: InMemoryDb): number {
  return (memory.collection("federalBudget").docs[0]!.debt as { principal: number }).principal;
}

function ledgerMovement(memory: InMemoryDb, account: string): number {
  return memory
    .collection("ledgerEntries")
    .docs.flatMap((row) => row.legs as LedgerLeg[])
    .filter((leg) => leg.account === account && leg.role === "primary")
    .reduce((sum, leg) => sum + leg.amount, 0);
}

describe("sovereign maturity refunding plan", () => {
  it("rounds up to whole units and caps at the retiring face and market capacity", () => {
    expect(
      planSovereignMaturityRefunding({
        shortfallLocal: 1_500,
        retiringFaceLocal: 10_000,
        alreadyRefundedLocal: 0,
        marketCapacityUnits: 100,
      })
    ).toEqual({ units: 2, faceLocal: 2_000, cashLocal: 2_000 });
    expect(
      planSovereignMaturityRefunding({
        shortfallLocal: 9_000,
        retiringFaceLocal: 10_000,
        alreadyRefundedLocal: 4_000,
        marketCapacityUnits: 100,
      })
    ).toEqual({ units: 6, faceLocal: 6_000, cashLocal: 6_000 });
    // Under the fiscal scale split the pool pays a tenth of face per unit:
    // the cash shortfall and cash cap buy ten times the book units.
    expect(
      planSovereignMaturityRefunding({
        shortfallLocal: 150,
        retiringFaceLocal: 1_000,
        alreadyRefundedLocal: 0,
        marketCapacityUnits: 100,
        cashPerUnitLocal: 100,
      })
    ).toEqual({ units: 2, faceLocal: 2_000, cashLocal: 200 });
    expect(
      planSovereignMaturityRefunding({
        shortfallLocal: 9_000,
        retiringFaceLocal: 10_000,
        alreadyRefundedLocal: 10_000,
        marketCapacityUnits: 100,
      }).refusal
    ).toBe("cap_exhausted");
    expect(
      planSovereignMaturityRefunding({
        shortfallLocal: 9_000,
        retiringFaceLocal: 10_000,
        alreadyRefundedLocal: 0,
        marketCapacityUnits: 0,
      }).refusal
    ).toBe("no_market_capacity");
  });
});

describe("unfunded sovereign maturity refinances instead of stalling", () => {
  it("rolls only the unfunded pool float of an overdue claim with refunding in escrow", async () => {
    const memory = world({ treasuryCash: 0, poolCash: 500 });
    const db = memory as unknown as Db;
    const { bond, args } = cashHolderBond(memory);
    const poolLeg = {
      collection: "bondMarketPools",
      filter: { _id: "USD" },
      path: "cashLocal",
      amount: 90_000,
      currencyCode: "USD" as const,
      localPerAnchor: 1,
      note: "Repay pool float",
    };
    Object.assign(bond, { totalIssued: 100_000, publicFloat: 90 });
    await memory
      .collection("bonds")
      .updateOne(
        { _id: bond._id },
        { $set: { totalIssued: bond.totalIssued, publicFloat: bond.publicFloat } }
      );
    const budget = memory.collection("federalBudget").docs[0]!;
    (budget.debt as { principal: number }).principal = 120_000;
    const input = {
      ...args,
      nonBankRepaymentLocal: 100_000,
      holderLegs: [...args.holderLegs, poolLeg],
    };
    const quote = await freezeFundedSovereignBondMaturityQuote(db, input);
    expect(quote).toBeTruthy();
    await memory.collection("bonds").updateOne(
      { _id: bond._id },
      {
        $set: {
          "sovereignMaturityClaim.escrowLocal": 20_000,
          "sovereignMaturityClaim.refundedFaceLocal": 20_000,
          "sovereignMaturityClaim.refundedHolderFaceLocal": 20_000,
        },
      }
    );

    const settle = (turn: number) =>
      settleFundedSovereignBondMaturity(db, {
        ...input,
        bond: memory.collection("bonds").docs[0] as unknown as Bond,
        turn,
      });
    const settled = await settle(31);
    expect(settled).toMatchObject({
      status: "applied",
      forcedRolloverFaceLocal: 80_000,
      cashPaidLocal: 20_000,
    });
    expect((await settle(32))?.key).toBe(settled?.key);
    expect(memory.collection("bonds").docs[0]).toMatchObject({
      matured: true,
      sovereignMaturityClaim: { paid: true, escrowLocal: 0 },
    });
    expect(memory.collection("bonds").docs[1]).toMatchObject({
      totalIssued: 80_000,
      publicFloat: 80,
    });
    expect(principal(memory)).toBe(100_000);
    expect(budget).toMatchObject({ treasuryCashLocal: 0, treasuryBalance: -70_000 });
    expect(ledgerMovement(memory, "government:US:USD")).toBe(-20_000);
    expect(memory.collection("bondMarketPools").docs[0]?.cashLocal).toBe(10_500);
    expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(6_000);
    expect(memory.collection("npps").docs[0]?.cash).toBe(4_000);
  });

  it("sells a refunding issue to the market and pays every holder principal", async () => {
    const memory = world({ treasuryCash: 500 });
    const { bond, args } = cashHolderBond(memory);
    const result = await settleFundedSovereignBondMaturity(memory as unknown as Db, args);

    expect(result?.status).toBe("applied");
    expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(6_000);
    expect(memory.collection("npps").docs[0]?.cash).toBe(4_000);
    const bonds = memory.collection("bonds").docs;
    const old = bonds.find((row) => String(row._id) === bond._id.toHexString())!;
    const refunding = bonds.find((row) => String(row._id) !== bond._id.toHexString())!;
    expect(old).toMatchObject({
      matured: true,
      sovereignMaturityClaim: { paid: true, refundedFaceLocal: 10_000 },
    });
    // Shortfall 9_500 rounds up to 10 whole units, capped at the retiring face.
    expect(refunding).toMatchObject({
      issuerType: "sovereign",
      countryId: "US",
      totalIssued: 10_000,
      publicFloat: 10,
      unsoldUnits: 0,
      matured: false,
      maturityTurn: 78,
      refundsSovereignMaturityClaimId: `sovereign-maturity:${bond._id.toHexString()}:24`,
    });
    // The pool bought the new paper with its own cash.
    expect(memory.collection("bondMarketPools").docs[0]?.cashLocal).toBe(990_000);
    const budget = memory.collection("federalBudget").docs[0]!;
    // 500 + 10_000 raised - 10_000 paid out.
    expect(budget.treasuryCashLocal).toBe(500);
    expect(ledgerMovement(memory, "government_cash:US:USD")).toBe(0);
    // Refinanced, not added: principal is unchanged and still at the ceiling.
    expect(principal(memory)).toBe(10_000);
    expect(memory.collection("bankMoneyMoves").docs.map((row) => row.status)).not.toContain(
      "rejected"
    );
  });

  it.each([1, 0.1])("escrows two market fills at cash per face %s", async (scale) => {
    const memory = world({
      treasuryCash: 500 * scale,
      poolCash: 5_000 * scale,
      stage: scale < 1 ? 3 : undefined,
    });
    const { args } = cashHolderBond(memory);
    const db = memory as unknown as Db;
    const budget = memory.collection("federalBudget").docs[0]!;
    const pool = memory.collection("bondMarketPools").docs[0]!;
    const source = memory.collection("bonds").docs[0]!;
    const scaledArgs = {
      ...args,
      nonBankRepaymentLocal: 10_000 * scale,
      holderLegs: args.holderLegs.map((leg) => ({ ...leg, amount: leg.amount * scale })),
    };

    expect(await settleFundedSovereignBondMaturity(db, scaledArgs)).toBeNull();
    expect(source.sovereignMaturityClaim).toMatchObject({
      escrowLocal: 4_000 * scale,
      refundedHolderFaceLocal: 4_000 * scale,
    });
    expect(budget.treasuryCashLocal).toBe(500 * scale);
    expect(principal(memory)).toBe(14_000);
    expect(ledgerMovement(memory, "government_cash:US:USD")).toBe(0);

    budget.treasuryCashLocal = 0;
    pool.cashLocal = 1_000_000;
    const settled = await settleFundedSovereignBondMaturity(db, { ...scaledArgs, turn: 31 });
    expect(settled).toMatchObject({ status: "applied", cashPaidLocal: 10_000 * scale });
    expect(source.sovereignMaturityClaim).toMatchObject({
      escrowLocal: 0,
      refundedHolderFaceLocal: 10_000 * scale,
      paid: true,
    });
    expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(6_000 * scale);
    expect(memory.collection("npps").docs[0]?.cash).toBe(4_000 * scale);
    expect(principal(memory)).toBe(10_000);
    expect(budget).toMatchObject({ treasuryCashLocal: 0, treasuryBalance: -50_000 });
    expect(pool.cashLocal).toBe(1_000_000 - 6_000 * scale);
    expect(ledgerMovement(memory, "government_cash:US:USD")).toBe(0);
    expect(ledgerMovement(memory, "government:US:USD")).toBe(0);
  });

  it("recovers an interrupted placement before quoting and pays only on completed funding", async () => {
    const memory = world({ treasuryCash: 0, poolCash: 5_000 });
    const { bond, args } = cashHolderBond(memory);
    const db = memory as unknown as Db;
    const bonds = memory.collection("bonds");
    const updateOne = bonds.updateOne.bind(bonds);
    let escrowWritesBlocked = true;
    vi.spyOn(bonds, "updateOne").mockImplementation(async (filter, update, options) => {
      const increment = Array.isArray(update)
        ? undefined
        : (update.$inc as Record<string, unknown> | undefined);
      if (escrowWritesBlocked && increment?.["sovereignMaturityClaim.escrowLocal"]) {
        throw new Error("Interrupted refunding escrow credit");
      }
      return updateOne(filter, update, options);
    });
    const key = `sovereign-refunding:sovereign-maturity:${bond._id.toHexString()}:24:holders:30`;
    const receipt = () => memory.collection("bankMoneyMoves").docs.find((row) => row._id === key);
    const settle = (turn: number) =>
      settleSovereignBondMaturityBond({
        db,
        bond,
        plan: {
          treasuryValuation: { anchorRate: 1, anchorRateSource: "observed", anchorRatePreset: "" },
          bankUnits: 0,
          nonBankRepaymentLocal: args.nonBankRepaymentLocal,
          holderLegs: args.holderLegs,
          currencyCode: "USD",
          maturityEntries: [],
        },
        turn,
        now: NOW,
        countryId: "US",
        budgetId: "federal",
        bondCcy: "USD",
        budgetsWithBankClaims: new Set(),
      });

    expect(await settle(30)).toBeNull();
    expect(receipt()?.status).toBe("partial");
    const pool = memory.collection("bondMarketPools").docs[0]!;
    expect(pool.cashLocal).toBe(1_000);
    pool.cashLocal = 100_000;
    const resume = vi.spyOn(settlementJournal, "resumeSettlement").mockResolvedValue({
      key,
      status: "partial",
      appliedLegs: [],
      appliedProjections: [],
      newlyAppliedProjections: [],
      error: "Escrow still unavailable",
    });
    expect(await settle(31)).toBeNull();
    expect(await settle(32)).toBeNull();
    expect(resume.mock.calls).toEqual([
      [db, key],
      [db, key],
    ]);
    resume.mockRestore();
    expect(receipt()?.status).toBe("partial");
    expect(pool.cashLocal).toBe(100_000);
    expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(0);
    expect(bonds.docs).toHaveLength(1);

    escrowWritesBlocked = false;
    const budget = memory.collection("federalBudget").docs[0]!;
    budget.treasuryCashLocal = 6_000;
    expect(await settle(33)).toEqual([expect.objectContaining({ amount: -10_000 })]);
    expect(receipt()?.status).toBe("applied");
    expect(pool.cashLocal).toBe(100_000);
    expect(budget).toMatchObject({ treasuryCashLocal: 0, treasuryBalance: -56_000 });
    expect(ledgerMovement(memory, "government_cash:US:USD")).toBe(-6_000);
    expect(ledgerMovement(memory, "government:US:USD")).toBe(-6_000);
    expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(6_000);
    expect(memory.collection("npps").docs[0]?.cash).toBe(4_000);
    expect(bonds.docs).toHaveLength(2);
    await settle(34);
    expect(pool.cashLocal).toBe(100_000);
    expect(budget.treasuryBalance).toBe(-56_000);
    expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(6_000);
  });

  it.each(["applied", "legacy incomplete"] as const)(
    "preserves the cap for a legacy receipt marked %s",
    async (status) => {
      const memory = world({ treasuryCash: 0 });
      const { bond, args } = cashHolderBond(memory);
      const db = memory as unknown as Db;
      const quote = (await freezeFundedSovereignBondMaturityQuote(db, args))!;
      const key = `sovereign-refunding:${quote.id}:holders:30`;
      const bonds = memory.collection("bonds");
      const journal = memory.collection("bankMoneyMoves");
      // Old receipts moved the full placement to spendable cash and set the same cap.
      const capProjection = {
        collection: "bonds",
        filter: { _id: bond._id, "sovereignMaturityClaim.id": quote.id },
        update: {
          $inc: {
            "sovereignMaturityClaim.refundedFaceLocal": 10_000,
            "sovereignMaturityClaim.refundedHolderFaceLocal": 10_000,
          },
        },
        note: "Record the legacy holder refunding",
      };
      const updateOne = bonds.updateOne.bind(bonds);
      const failure = vi
        .spyOn(bonds, "updateOne")
        .mockImplementation(async (filter, update, options) => {
          const increment = Array.isArray(update)
            ? undefined
            : (update.$inc as Record<string, unknown> | undefined);
          if (
            status === "legacy incomplete" &&
            increment?.["sovereignMaturityClaim.refundedHolderFaceLocal"]
          ) {
            throw new Error("Interrupted legacy cap projection");
          }
          return updateOne(filter, update, options);
        });
      const placement = commitSovereignPrimary(
        db,
        {
          key,
          countryId: "US",
          turn: 30,
          currency: "USD",
          budgetId: "federal",
          poolCash: 10_000,
          monetaryCash: 0,
          face: 10_000,
          annualCoupon: 0,
          now: NOW,
        },
        [capProjection],
        await loadPrimaryAccounting(db)
      );
      if (status === "legacy incomplete") {
        await expect(placement).rejects.toThrow();
        // Older journals marked legs applied before completing the projections.
        await journal.updateOne({ _id: key }, { $set: { status: "applied" } });
      } else {
        await placement;
      }
      failure.mockRestore();

      const budget = memory.collection("federalBudget").docs[0]!;
      expect(budget.treasuryCashLocal).toBe(10_000);
      budget.treasuryCashLocal = 6_000;
      const receipt = () => journal.docs.find((row) => row._id === key);
      const originalLegs = JSON.stringify(receipt()?.legs);
      expect(await settleFundedSovereignBondMaturity(db, { ...args, turn: 31 })).toBeNull();
      expect(receipt()).toMatchObject({
        status: "applied",
        projectionsCompletedAt: expect.any(Date),
      });
      expect(JSON.stringify(receipt()?.legs)).toBe(originalLegs);
      expect(bonds.docs[0]?.sovereignMaturityClaim).toMatchObject({
        escrowLocal: 0,
        refundedHolderFaceLocal: 10_000,
      });
      expect(memory.collection("bondMarketPools").docs[0]?.cashLocal).toBe(990_000);
      expect(journal.docs).toHaveLength(1);

      budget.treasuryCashLocal = 10_000;
      expect(await settleFundedSovereignBondMaturity(db, { ...args, turn: 32 })).toMatchObject({
        status: "applied",
        cashPaidLocal: 10_000,
      });
      expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(6_000);
    }
  );

  it("leaves a funded maturity on the ordinary cash path", async () => {
    const memory = world({ treasuryCash: 10_000 });
    const { args } = cashHolderBond(memory);
    const result = await settleFundedSovereignBondMaturity(memory as unknown as Db, args);
    expect(result?.status).toBe("applied");
    expect(memory.collection("bonds").docs).toHaveLength(1);
    expect(memory.collection("bondMarketPools").docs[0]?.cashLocal).toBe(1_000_000);
    expect(memory.collection("federalBudget").docs[0]?.treasuryCashLocal).toBe(0);
    expect(principal(memory)).toBe(0);
  });

  it("is replay safe: a second pass sells nothing and pays nobody twice", async () => {
    const memory = world({ treasuryCash: 500 });
    const { args } = cashHolderBond(memory);
    await settleFundedSovereignBondMaturity(memory as unknown as Db, args);
    const bonds = JSON.stringify(memory.collection("bonds").docs);
    const pool = memory.collection("bondMarketPools").docs[0]?.cashLocal;
    const replay = await settleFundedSovereignBondMaturity(memory as unknown as Db, args);
    expect(replay?.status === "applied" || replay?.status === "replayed").toBe(true);
    expect(JSON.stringify(memory.collection("bonds").docs)).toBe(bonds);
    expect(memory.collection("bondMarketPools").docs[0]?.cashLocal).toBe(pool);
    expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(6_000);
    expect(principal(memory)).toBe(10_000);
  });

  it.each(["new", "existing"] as const)(
    "waits for %s partial funding before paying holders and can finish on the next turn",
    async (funding) => {
      const memory = world({ treasuryCash: 3_500 });
      const db = memory as unknown as Db;
      const { bond, args } = cashHolderBond(memory);
      await freezeFundedSovereignBondMaturityQuote(db, args);
      const currentRate = 2;
      memory.collection("exchangeRates").docs[0]!.rate = currentRate;

      const settle = (turn: number) =>
        settleSovereignBondMaturityBond({
          db,
          bond: memory.collection("bonds").docs[0] as unknown as Bond,
          plan: {
            treasuryValuation: {
              anchorRate: currentRate,
              anchorRateSource: "observed",
              anchorRatePreset: "",
            },
            currencyCode: args.currencyCode,
            bankUnits: 0,
            nonBankRepaymentLocal: args.nonBankRepaymentLocal,
            holderLegs: args.holderLegs,
            maturityEntries: [],
          },
          turn,
          now: NOW,
          countryId: "US",
          budgetId: "federal",
          bondCcy: args.currencyCode,
          budgetsWithBankClaims: new Set(),
        });

      const ledger = memory.collection("ledgerEntries");
      const insertOne = ledger.insertOne.bind(ledger);
      let witnessFailures = 0;
      const witnessWrite = vi.spyOn(ledger, "insertOne").mockImplementation(async (doc) => {
        if (doc.emitSite === "budget/treasuryPaymentWitness" && witnessFailures > 0) {
          witnessFailures -= 1;
          throw new Error("Treasury witness write unavailable");
        }
        return insertOne(doc);
      });

      const fundingKey = `sovereign-maturity:${bond._id.toHexString()}:24:fund:30`;
      const receipts = memory.collection("bankMoneyMoves").docs;
      const fundingReceipt = () => receipts.find((row) => row._id === fundingKey);
      const fundingWitnesses = () =>
        ledger.docs.filter((row) => row.emitSite === "budget/treasuryPaymentWitness");

      if (funding === "existing") {
        witnessFailures = Number.POSITIVE_INFINITY;
        await settleFundedSovereignBondMaturity(db, {
          ...args,
          treasuryLocalPerAnchor: currentRate,
        });
        expect(fundingReceipt()?.status).toBe("partial");
      }

      // The new attempt writes and resumes once. Recovery of an existing
      // receipt resumes once. Any extra retry by the caller would now succeed.
      witnessFailures = funding === "new" ? 2 : 1;
      const pendingTurn = funding === "new" ? 30 : 31;
      await expect(settle(pendingTurn)).resolves.toBeNull();
      expect(witnessFailures).toBe(0);
      expect(fundingReceipt()?.status).toBe("partial");
      expect(fundingWitnesses()).toHaveLength(0);
      expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(0);
      expect(memory.collection("npps").docs[0]?.cash).toBe(0);

      const pool = memory.collection("bondMarketPools").docs[0]!;
      const budget = memory.collection("federalBudget").docs[0]!;
      expect(pool.cashLocal).toBe(993_000);
      expect(budget.treasuryCashLocal).toBe(500);
      const signedPosition = budget.treasuryBalance;

      const nextTurn = pendingTurn + 1;
      expect(await settle(nextTurn)).toEqual([
        expect.objectContaining({ type: "gov_bond_maturity_payment", amount: -10_000 }),
      ]);
      expect(fundingReceipt()?.status).toBe("applied");
      const payoutKey = fundingKey.replace(":fund:30", ":payout");
      expect(receipts.find((row) => row._id === payoutKey)?.status).toBe("applied");

      await settle(nextTurn + 1);
      expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(6_000);
      expect(memory.collection("npps").docs[0]?.cash).toBe(4_000);
      expect(memory.collection("bonds").docs[0]).toMatchObject({
        matured: true,
        sovereignMaturityClaim: { paid: true, escrowLocal: 0 },
      });
      expect(pool.cashLocal).toBe(993_000);
      expect(budget.treasuryCashLocal).toBe(500);
      expect(budget.treasuryBalance).toBe(signedPosition);

      const fundingValuation = (
        fundingReceipt()?.legs as { amount: number; valuation: { localPerAnchor: number } }[]
      )[0]!;
      expect(fundingValuation.amount).toBe(3_000);
      expect(fundingValuation.valuation.localPerAnchor).toBe(args.treasuryLocalPerAnchor);
      expect(fundingWitnesses()).toEqual([
        expect.objectContaining({
          legs: expect.arrayContaining([
            expect.objectContaining({
              account: "government:US:USD",
              role: "primary",
              amount: -10_000,
              anchorAmount: -10_000 / args.treasuryLocalPerAnchor,
            }),
            expect.objectContaining({
              account: "government_cash:US:USD",
              role: "primary",
              amount: -3_000,
              anchorAmount: -3_000 / args.treasuryLocalPerAnchor,
            }),
          ]),
        }),
      ]);
      witnessWrite.mockRestore();
    }
  );

  it("shares accounting within a maturity wave but still checks each pool balance", async () => {
    const memory = world({ treasuryCash: 0, poolCash: 0 });
    const db = memory as unknown as Db;
    const { bond, args } = cashHolderBond(memory);
    const maturityWave = await loadSovereignMaturityWave(db, [bond]);
    const rates = vi.spyOn(memory.collection("exchangeRates"), "find");
    const run = (turn: number) =>
      settleFundedSovereignBondMaturity(db, {
        ...args,
        turn,
        bond: memory.collection("bonds").docs[0] as unknown as Bond,
        maturityWave,
      });
    expect(await run(30)).toBeNull();
    expect(await run(30)).toBeNull();
    expect(rates).toHaveBeenCalledTimes(1);
    expect(await run(31)).toBeNull();
    expect(rates).toHaveBeenCalledTimes(2);
    memory.collection("bondMarketPools").docs[0]!.cashLocal = 1_000_000;
    expect((await run(31))?.status).toBe("applied");
    expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(6_000);
    expect(principal(memory)).toBe(10_000);
    rates.mockRestore();
  });

  it("waits without defaulting when the market has no cash, then refinances later", async () => {
    const memory = world({ treasuryCash: 0, poolCash: 0 });
    const { bond, args } = cashHolderBond(memory);
    expect(await settleFundedSovereignBondMaturity(memory as unknown as Db, args)).toBeNull();
    expect(memory.collection("bonds").docs).toHaveLength(1);
    expect(memory.collection("bonds").docs[0]).toMatchObject({ matured: false, defaulted: false });

    memory.collection("bondMarketPools").docs[0]!.cashLocal = 1_000_000;
    const fresh = memory
      .collection("bonds")
      .docs.find((row) => String(row._id) === bond._id.toHexString()) as unknown as Bond;
    const later = await settleFundedSovereignBondMaturity(memory as unknown as Db, {
      ...args,
      bond: fresh,
      turn: 31,
    });
    expect(later?.status).toBe("applied");
    expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(6_000);
    expect(principal(memory)).toBe(10_000);
  });
});

describe("bank holder of an unfunded maturity", () => {
  function bankWorld(status: "active" | "failed" | "resolved", poolCash?: number) {
    const memory = world({ treasuryCash: 100, poolCash });
    memory.seed("corporations", [
      {
        _id: bankId,
        bankCharter: {
          status: status === "active" ? "active" : "failed",
          currency: "USD",
          charteredTurn: 4,
          cashReserves: 0,
          ...(status === "active" ? {} : { failedTurn: 20, resolutionClaimedTurn: 20 }),
          ...(status === "resolved" ? { depositorsResolvedTurn: 20 } : {}),
        },
      },
    ]);
    const holderId = new ObjectId();
    memory.seed("characters", [{ _id: holderId, cashOnHand: 0 }]);
    const bond = {
      _id: new ObjectId(),
      corporationId: new ObjectId(),
      issuerName: "Fixture Treasury",
      issuerType: "sovereign",
      countryId: "US",
      currencyCode: "USD",
      totalIssued: 10_000,
      couponRate: 8,
      maturityTurn: 24,
      matured: false,
      defaulted: false,
      holders: [
        { bankId, charteredTurn: 4, units: 7, avgCostPerUnit: 1_000 },
        { characterId: holderId, units: 3 },
      ],
      publicFloat: 0,
    } as unknown as Bond;
    memory.seed("bonds", [bond] as unknown as Record<string, unknown>[]);
    const holderLegs = [
      {
        collection: "characters",
        filter: { _id: holderId },
        path: "cashOnHand",
        amount: 3_000,
        currencyCode: "USD" as const,
        localPerAnchor: 1,
        note: "Pay the character holder",
      },
    ];
    const settle = (turn: number) =>
      settleSovereignBondMaturityBond({
        db: memory as unknown as Db,
        bond: memory
          .collection("bonds")
          .docs.find((row) => String(row._id) === bond._id.toHexString()) as unknown as Bond,
        plan: {
          treasuryValuation: {
            anchorRate: 1,
            anchorRateSource: "observed",
            anchorRatePreset: "",
          },
          currencyCode: "USD",
          bankUnits: 7,
          nonBankRepaymentLocal: 3_000,
          holderLegs,
          maturityEntries: [],
        },
        turn,
        now: NOW,
        countryId: "US",
        budgetId: "federal",
        bondCcy: "USD",
        budgetsWithBankClaims: new Set(),
      });
    return { memory, bond, settle };
  }

  it.each(["active", "failed"] as const)(
    "refinances and pays the %s bank's escrow claim, then the other holders",
    async (status) => {
      const { memory, bond, settle } = bankWorld(status);
      const entries = await settle(30);

      expect(entries).not.toBeNull();
      const bank = memory.collection("corporations").docs[0]!;
      expect((bank.bankCharter as { cashReserves: number }).cashReserves).toBe(7_000);
      expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(3_000);
      const budget = memory.collection("federalBudget").docs[0]!;
      expect(budget.bankSovereignClaims).toEqual([]);
      const old = memory
        .collection("bonds")
        .docs.find((row) => String(row._id) === bond._id.toHexString())!;
      expect(old).toMatchObject({ matured: true, sovereignMaturityClaim: { paid: true } });
      const refunded = memory
        .collection("bonds")
        .docs.filter((row) => row.refundsSovereignMaturityClaimId)
        .reduce((sum, row) => sum + Number(row.totalIssued), 0);
      // Bank gap 6_900 rounds up to 7 units; the 2_900 residual gap to 3 units.
      // Together they reach, and never pass, the 10_000 face being retired.
      expect(refunded).toBe(10_000);
      expect(principal(memory)).toBeLessThanOrEqual(10_000);

      // Replay settles nothing new.
      const snapshot = JSON.stringify(memory.collection("bonds").docs);
      await settle(30);
      expect(JSON.stringify(memory.collection("bonds").docs)).toBe(snapshot);
      expect((bank.bankCharter as { cashReserves: number }).cashReserves).toBe(7_000);
    }
  );
  const bondOf = (memory: InMemoryDb, bond: Bond) =>
    memory.collection("bonds").docs.find((row) => String(row._id) === bond._id.toHexString())!;
  const claimOf = (memory: InMemoryDb, bond: Bond) =>
    bondOf(memory, bond).sovereignMaturityClaim as Record<string, number>;
  const cashReserves = (memory: InMemoryDb) =>
    (memory.collection("corporations").docs[0]!.bankCharter as { cashReserves: number })
      .cashReserves;
  const treasuryCash = (memory: InMemoryDb) =>
    Number(memory.collection("federalBudget").docs[0]!.treasuryCashLocal);
  const refundingIssues = (memory: InMemoryDb) =>
    memory.collection("bonds").docs.filter((row) => row.refundsSovereignMaturityClaimId);

  it("witnesses the actual Treasury cash change on routed bank refunding", async () => {
    const { memory, settle } = bankWorld("active", 7_000);
    memory.collection("federalBudget").docs[0]!.treasuryCashLocal = 1_000;
    const initialCash = treasuryCash(memory);
    expect(await settle(30)).toBeNull();
    expect(cashReserves(memory)).toBe(7_000);
    expect(treasuryCash(memory)).toBe(0);
    expect(ledgerMovement(memory, "government_cash:US:USD")).toBe(
      treasuryCash(memory) - initialCash
    );
  });

  it("pays the bank in the same pass after an earlier sweep spent the turn's funding key", async () => {
    // Turn 29: the market is dry, so the claim freezes and stays unpaid.
    const { memory, bond, settle } = bankWorld("failed", 0);
    expect(await settle(29)).toBeNull();
    memory.collection("bondMarketPools").docs[0]!.cashLocal = 1_000_000;

    // Turn 30: the per-turn claim sweep runs first and burns funding:30 on a refusal.
    const book = memory.collection("federalBudget").docs[0]!.bankSovereignClaims as never;
    await settleBankSovereignClaims(
      memory as unknown as Db,
      { _id: "federal", countryId: "US", bankSovereignClaims: book },
      30
    );
    const claimId = `bank-sovereign-maturity:${bond._id.toHexString()}:${bankId.toHexString()}:4`;
    expect(
      memory.collection("bankMoneyMoves").docs.find((row) => row._id === `${claimId}:funding:30`)
        ?.status
    ).toBe("rejected");

    // The bond phase then refinances and must still pay the bank this turn.
    expect(await settle(30)).not.toBeNull();
    expect(cashReserves(memory)).toBe(7_000);
    expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(3_000);
    expect(bondOf(memory, bond).matured).toBe(true);
    // Refunding proceeds never pooled in Treasury cash for other outflows.
    expect(treasuryCash(memory)).toBeLessThan(1_000);
    expect(claimOf(memory, bond).refundedBankFaceLocal).toBe(7_000);
  });

  it("borrows only the gap when earlier refunding cash leaked from the Treasury", async () => {
    const { memory, bond, settle } = bankWorld("active", 0);
    await settle(29);
    memory.collection("bondMarketPools").docs[0]!.cashLocal = 1_000_000;
    // State the old code left: 7_000 raised into Treasury cash, 600 spent elsewhere.
    claimOf(memory, bond).refundedFaceLocal = 7_000;
    memory.collection("federalBudget").docs[0]!.treasuryCashLocal = 6_500;

    expect(await settle(31)).not.toBeNull();
    expect(cashReserves(memory)).toBe(7_000);
    expect(claimOf(memory, bond).refundedBankFaceLocal).toBe(1_000);
    expect(memory.collection("characters").docs[0]?.cashOnHand).toBe(3_000);
  });

  it("stops borrowing for the bank once refunding reached the bank lots' face", async () => {
    const { memory, bond, settle } = bankWorld("active", 0);
    await settle(29);
    memory.collection("bondMarketPools").docs[0]!.cashLocal = 1_000_000;
    claimOf(memory, bond).refundedBankFaceLocal = 7_000;

    expect(await settle(30)).toBeNull();
    expect(refundingIssues(memory)).toHaveLength(0);
    expect(cashReserves(memory)).toBe(0);
    expect(bondOf(memory, bond)).toMatchObject({ matured: false, defaulted: false });
  });

  it("routes a resolved estate's principal to deposit insurance, not the owner", async () => {
    const { memory, bond, settle } = bankWorld("resolved");
    expect(await settle(30)).not.toBeNull();
    expect(cashReserves(memory)).toBe(0);
    expect(memory.collection("depositInsuranceFunds").docs[0]).toMatchObject({
      _id: "USD",
      balance: 7_000,
    });
    expect(bondOf(memory, bond).matured).toBe(true);
  });
});
