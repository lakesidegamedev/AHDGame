import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { getDb } from "@/lib/mongodb";
import { auditUnifiedTreasuryCashConservation } from "@/lib/resetFinance/treasuryTarget";
import {
  canAuthorizeSovereignBuyback,
  executeSovereignBondBuyback,
  loadSovereignBuybackOverview,
} from "./sovereignBuyback";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/news", () => ({ createSystemNewsPost: vi.fn().mockResolvedValue(undefined) }));

function makeV2Seeds(countries: string[]) {
  return Object.fromEntries(
    (["metrics", "cabinet"] as const).map((system) => [
      system,
      {
        worldId: "world-2027",
        revision: RESET_V2_SEED_REVISION[system],
        sourceTurn: 1,
        completedAt: "verified",
        verificationHash: "hash",
        countries,
      },
    ])
  );
}

function seedSixMajorWorld(turn = 12) {
  const { memory, db } = createTransactionalMemoryDb();
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

  memory.seed("gameConfig", [
    {
      _id: "default",
      treasuryCashLedgerEnabled: true,
      ledgerShadow: false,
    },
  ]);
  memory.seed("gameState", [
    {
      _id: "current",
      currentTurn: turn,
      preset: "2027-default",
      forexEnabled: true,
      resetWorldId: "world-2027",
      metricsSystemVersion: "v2",
      cabinetSystemVersion: "v2",
      resetVersionSeeds: makeV2Seeds(["US", "CA", "UK", "JP"]),
    },
  ]);
  memory.seed("exchangeRates", [
    { _id: "USD", currencyCode: "USD", rate: 1 },
    { _id: "CAD", currencyCode: "CAD", rate: 1.4 },
    { _id: "GBP", currencyCode: "GBP", rate: 0.8 },
    { _id: "EUR", currencyCode: "EUR", rate: 0.9 },
    { _id: "JPY", currencyCode: "JPY", rate: 150 },
    { _id: "CNY", currencyCode: "CNY", rate: 7.2 },
  ]);
  memory.seed("centralBanks", [
    { _id: "US", countryId: "US", currencyCode: "USD", reserveBalance: 50_000 },
    { _id: "CA", countryId: "CA", currencyCode: "CAD", reserveBalance: 50_000 },
    { _id: "UK", countryId: "UK", currencyCode: "GBP", reserveBalance: 50_000 },
    { _id: "ECB", countryId: "DE", currencyCode: "EUR", reserveBalance: 50_000 },
    { _id: "JP", countryId: "JP", currencyCode: "JPY", reserveBalance: 50_000 },
    { _id: "CN", countryId: "CN", currencyCode: "CNY", reserveBalance: 50_000 },
  ]);
  memory.seed("bondMarketPools", [
    { _id: "USD", cashLocal: 100_000 },
    { _id: "CAD", cashLocal: 100_000 },
    { _id: "GBP", cashLocal: 100_000 },
    { _id: "EUR", cashLocal: 100_000 },
    { _id: "JPY", cashLocal: 100_000 },
    { _id: "CNY", cashLocal: 100_000 },
  ]);
  memory.seed("federalBudget", [
    {
      _id: "federal",
      countryId: "US",
      currencyCode: "USD",
      gdp: 1_000_000,
      revenue: { total: 480_000 },
      spending: { total: 480_000, debtInterest: 19_200 },
      surplus: 0,
      debt: { principal: 400_000, interestRate: 0.048, ceiling: 1_500_000 },
      debtToGdpRatio: 0.4,
      creditRating: "AAA",
      treasuryCashLocal: 0,
      treasuryBalance: 250_000,
    },
    {
      _id: "CA",
      countryId: "CA",
      currencyCode: "CAD",
      gdp: 1_000_000,
      revenue: { total: 480_000 },
      spending: { total: 480_000, debtInterest: 19_200 },
      surplus: 0,
      debt: { principal: 400_000, interestRate: 0.048, ceiling: 1_500_000 },
      debtToGdpRatio: 0.4,
      creditRating: "AAA",
      treasuryCashLocal: 0,
      treasuryBalance: 250_000,
    },
    {
      _id: "UK",
      countryId: "UK",
      currencyCode: "GBP",
      gdp: 1_000_000,
      revenue: { total: 480_000 },
      spending: { total: 480_000, debtInterest: 19_200 },
      surplus: 0,
      debt: { principal: 400_000, interestRate: 0.048, ceiling: 1_500_000 },
      debtToGdpRatio: 0.4,
      creditRating: "AA",
      treasuryCashLocal: 0,
      treasuryBalance: 250_000,
    },
    {
      _id: "JP",
      countryId: "JP",
      currencyCode: "JPY",
      gdp: 1_000_000,
      revenue: { total: 480_000 },
      spending: { total: 480_000, debtInterest: 19_200 },
      surplus: 0,
      debt: { principal: 400_000, interestRate: 0.048, ceiling: 1_500_000 },
      debtToGdpRatio: 0.4,
      creditRating: "A",
      treasuryCashLocal: 0,
      treasuryBalance: 250_000,
    },
    {
      _id: "DE",
      countryId: "DE",
      currencyCode: "EUR",
      gdp: 1_000_000,
      revenue: { total: 480_000 },
      spending: { total: 480_000, debtInterest: 19_200 },
      surplus: 0,
      debt: { principal: 400_000, interestRate: 0.048, ceiling: 1_500_000 },
      debtToGdpRatio: 0.4,
      creditRating: "AAA",
      treasuryCashLocal: 250_000,
      treasuryBalance: 250_000,
    },
    {
      _id: "CN",
      countryId: "CN",
      currencyCode: "CNY",
      gdp: 1_000_000,
      revenue: { total: 480_000 },
      spending: { total: 480_000, debtInterest: 19_200 },
      surplus: 0,
      debt: { principal: 400_000, interestRate: 0.048, ceiling: 1_500_000 },
      debtToGdpRatio: 0.4,
      creditRating: "A",
      treasuryCashLocal: 250_000,
      treasuryBalance: 250_000,
    },
  ]);
  memory.seed(
    "resetNationalTreasuries",
    (["US", "CA", "UK", "JP"] as const).map((countryId) => ({
      _id: countryId,
      countryId,
      worldId: "world-2027",
      sourceTurn: 1,
      settledThroughTurn: turn - 1,
      cash: 250_000,
      debt: 400_000,
      debtCeiling: 1_500_000,
      emergencyAdvance: 0,
      arrears: { interest: 0, mandatory: 0, grants: 0, existing: 0, new: 0 },
    }))
  );

  return { memory, db: db as unknown as Db };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("sovereign bond buyback atomic settlement and unified treasury audit", () => {
  it("conserves cash penny-for-penny across all holder types on resetNationalTreasuries (UK)", async () => {
    const { memory, db } = seedSixMajorWorld(12);
    const bondId = new ObjectId();
    const charId = new ObjectId();
    const corpId = new ObjectId();
    const bankId = new ObjectId();
    const fundId = new ObjectId();
    const nppId = new ObjectId();
    const missingCharId = new ObjectId();

    memory.seed("characters", [
      { _id: charId, name: "Investor", currencyBalances: { personal: { GBP: 1_000 } } },
    ]);
    memory.seed("corporations", [
      {
        _id: corpId,
        name: "BritCorp",
        countryId: "UK",
        liquidCurrencyCode: "GBP",
        liquidCapital: 5_000,
      },
      {
        _id: bankId,
        name: "Thames Bank",
        countryId: "UK",
        liquidCurrencyCode: "GBP",
        bankCharter: { status: "active", currency: "GBP", charteredTurn: 1, cashReserves: 10_000 },
      },
    ]);
    memory.seed("indexFunds", [{ _id: fundId, name: "FTSE Bond Fund", cashAnchor: 2_000 }]);
    memory.seed("npps", [{ _id: nppId, name: "Peer Investor", nppInvestmentCashAnchor: 500 }]);
    memory.seed("bonds", [
      {
        _id: bondId,
        issuerType: "sovereign",
        corporationId: new ObjectId(),
        countryId: "UK",
        issuerName: "HM Treasury",
        faceValue: BOND_UNIT_FACE_VALUE,
        couponRate: 4.8,
        maturityTurns: 48,
        issuedAtTurn: 12,
        maturityTurn: 60,
        marketPrice: 1.0,
        totalIssued: 50 * BOND_UNIT_FACE_VALUE,
        publicFloat: 15,
        centralBankHoldings: 5,
        currencyCode: "GBP",
        holders: [
          { characterId: charId, units: 10 },
          { corporationId: corpId, units: 5 },
          { bankId, charteredTurn: 1, units: 5 },
          { fundId, units: 4 },
          { nppId, units: 4 },
          { characterId: missingCharId, units: 2 }, // departed holder redirects to pool
        ],
        defaulted: false,
        defaultedAtTurn: null,
        matured: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const outcome = await executeSovereignBondBuyback(db, {
      countryId: "UK",
      bondId: bondId.toHexString(),
      units: 50,
      actorName: "Chancellor",
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    // 50 units * 1,006 GBP/unit (1,000 par + 5 call premium + 1 accrued coupon) = 50,300 GBP.
    expect(outcome.receipt.totalCashCostLocal).toBe(50_300);
    expect(outcome.receipt.retiredFaceLocal).toBe(50_000);
    expect(outcome.receipt.fullRetirement).toBe(true);
    expect(outcome.receipt.ledgerKind).toBe("resetNationalTreasuries");

    // Verify canonical Treasury debit happened on resetNationalTreasuries, NOT federalBudget.treasuryCashLocal.
    const ukReset = memory.collection("resetNationalTreasuries").docs.find((d) => d._id === "UK")!;
    const ukBudget = memory.collection("federalBudget").docs.find((d) => d._id === "UK")!;
    expect(ukReset.cash).toBe(250_000 - 50_300);
    expect(ukReset.debt).toBe(400_000 - 50_000);
    expect(ukBudget.treasuryCashLocal).toBe(0);
    expect((ukBudget.debt as { principal: number }).principal).toBe(350_000);

    // Verify exact penny-for-penny conservation across every destination account!
    const pool = memory.collection("bondMarketPools").docs.find((d) => d._id === "GBP")!;
    const cb = memory.collection("centralBanks").docs.find((d) => d._id === "UK")!;
    const charDoc = memory
      .collection("characters")
      .docs.find((d) => String(d._id) === charId.toHexString())!;
    const corpDoc = memory
      .collection("corporations")
      .docs.find((d) => String(d._id) === corpId.toHexString())!;
    const bankDoc = memory
      .collection("corporations")
      .docs.find((d) => String(d._id) === bankId.toHexString())!;
    const fundDoc = memory
      .collection("indexFunds")
      .docs.find((d) => String(d._id) === fundId.toHexString())!;
    const nppDoc = memory
      .collection("npps")
      .docs.find((d) => String(d._id) === nppId.toHexString())!;

    // Pool gets 15 float + 2 departed holder = 17 units * 1,006 = 17,102 GBP
    const poolDelta = (pool.cashLocal as number) - 100_000;
    const cbDelta = (cb.reserveBalance as number) - 50_000;
    const charDelta =
      (charDoc.currencyBalances as { personal: { GBP: number } }).personal.GBP - 1_000;
    const corpDelta = (corpDoc.liquidCapital as number) - 5_000;
    const bankDelta = (bankDoc.bankCharter as { cashReserves: number }).cashReserves - 10_000;
    // Fund & NPP are stored in anchor (GBP rate = 0.8 => local = anchor * 0.8)
    const fundDeltaLocal = ((fundDoc.cashAnchor as number) - 2_000) * 0.8;
    const nppDeltaLocal = ((nppDoc.nppInvestmentCashAnchor as number) - 500) * 0.8;

    expect(poolDelta).toBeCloseTo(17 * 1_006, 2);
    expect(cbDelta).toBeCloseTo(5 * 1_006, 2);
    expect(charDelta).toBeCloseTo(10 * 1_006, 2);
    expect(corpDelta).toBeCloseTo(5 * 1_006, 2);
    expect(bankDelta).toBeCloseTo(5 * 1_006, 2);
    expect(fundDeltaLocal).toBeCloseTo(4 * 1_006, 2);
    expect(nppDeltaLocal).toBeCloseTo(4 * 1_006, 2);

    const totalCreditedLocal =
      poolDelta + cbDelta + charDelta + corpDelta + bankDelta + fundDeltaLocal + nppDeltaLocal;
    expect(totalCreditedLocal).toBeCloseTo(50_300, 2);

    // Bond is marked fully matured/retired.
    const bondDoc = memory.collection("bonds").docs[0]!;
    expect(bondDoc.matured).toBe(true);
    expect(bondDoc.totalIssued).toBe(0);
    expect(bondDoc.publicFloat).toBe(0);
    expect(bondDoc.holders).toEqual([]);

    // Unified treasury conservation audit remains clean across all 6 full-sim majors.
    const audit = await auditUnifiedTreasuryCashConservation(db);
    expect(audit.ok).toBe(true);
    expect(audit.issues).toEqual([]);
  });

  it("settles DE and CN early buybacks cleanly on federalBudget.treasuryCashLocal with zero drift", async () => {
    const { memory, db } = seedSixMajorWorld(12);
    const deBondId = new ObjectId();
    const cnBondId = new ObjectId();

    memory.seed("bonds", [
      {
        _id: deBondId,
        issuerType: "sovereign",
        corporationId: new ObjectId(),
        countryId: "DE",
        issuerName: "Bund",
        faceValue: BOND_UNIT_FACE_VALUE,
        couponRate: 4.8,
        maturityTurns: 48,
        issuedAtTurn: 12,
        maturityTurn: 60,
        marketPrice: 1.0,
        totalIssued: 40 * BOND_UNIT_FACE_VALUE,
        publicFloat: 30,
        centralBankHoldings: 10,
        currencyCode: "EUR",
        holders: [],
        defaulted: false,
        defaultedAtTurn: null,
        matured: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: cnBondId,
        issuerType: "sovereign",
        corporationId: new ObjectId(),
        countryId: "CN",
        issuerName: "PRC Treasury",
        faceValue: BOND_UNIT_FACE_VALUE,
        couponRate: 4.8,
        maturityTurns: 48,
        issuedAtTurn: 12,
        maturityTurn: 60,
        marketPrice: 1.0,
        totalIssued: 40 * BOND_UNIT_FACE_VALUE,
        publicFloat: 40,
        centralBankHoldings: 0,
        currencyCode: "CNY",
        holders: [],
        defaulted: false,
        defaultedAtTurn: null,
        matured: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const deResult = await executeSovereignBondBuyback(db, {
      countryId: "DE",
      bondId: deBondId.toHexString(),
      units: 20,
      actorName: "Finance Minister",
    });
    const cnResult = await executeSovereignBondBuyback(db, {
      countryId: "CN",
      bondId: cnBondId.toHexString(),
      units: 25,
      actorName: "Minister of Finance",
    });

    expect(deResult.ok).toBe(true);
    expect(cnResult.ok).toBe(true);
    if (!deResult.ok || !cnResult.ok) return;

    expect(deResult.receipt.ledgerKind).toBe("federalBudget.treasuryCashLocal");
    expect(cnResult.receipt.ledgerKind).toBe("federalBudget.treasuryCashLocal");

    const deBudget = memory.collection("federalBudget").docs.find((d) => d._id === "DE")!;
    const cnBudget = memory.collection("federalBudget").docs.find((d) => d._id === "CN")!;
    expect(deBudget.treasuryCashLocal).toBe(250_000 - deResult.receipt.totalCashCostLocal);
    expect(cnBudget.treasuryCashLocal).toBe(250_000 - cnResult.receipt.totalCashCostLocal);

    // DE central bank holdings route to ECB!
    const ecb = memory.collection("centralBanks").docs.find((d) => d._id === "ECB")!;
    expect(ecb.reserveBalance).toBeCloseTo(50_000 + 5 * 1_006, 2);

    const audit = await auditUnifiedTreasuryCashConservation(db);
    expect(audit.ok).toBe(true);
    expect(audit.countries.map((c) => [c.countryId, c.canonicalLedger])).toEqual([
      ["US", "resetNationalTreasuries"],
      ["CA", "resetNationalTreasuries"],
      ["UK", "resetNationalTreasuries"],
      ["DE", "federalBudget.treasuryCashLocal"],
      ["JP", "resetNationalTreasuries"],
      ["CN", "federalBudget.treasuryCashLocal"],
    ]);
  });

  it("authorizes Finance Minister, President, Prime Minister, and admin, while blocking ordinary players", async () => {
    const { memory, db } = seedSixMajorWorld(12);
    const treasurySecId = new ObjectId();
    const presidentId = new ObjectId();
    const ukPmId = new ObjectId();
    const citizenId = new ObjectId();

    memory.seed("cabinetMembers", [
      {
        _id: new ObjectId(),
        countryId: "US",
        positionId: "secretary_of_treasury",
        characterId: treasurySecId,
      },
    ]);
    memory.seed("electedOfficials", [
      {
        _id: new ObjectId(),
        countryId: "US",
        officeType: "president",
        characterId: presidentId,
        isNPP: false,
      },
    ]);
    memory.seed("governmentFormations", [{ _id: "UK", status: "formed", pmCharacterId: ukPmId }]);

    expect(await canAuthorizeSovereignBuyback(db, "US", treasurySecId, false)).toBe(true);
    expect(await canAuthorizeSovereignBuyback(db, "US", presidentId, false)).toBe(true);
    expect(await canAuthorizeSovereignBuyback(db, "UK", ukPmId, false)).toBe(true);
    expect(await canAuthorizeSovereignBuyback(db, "US", citizenId, false)).toBe(false);
    expect(await canAuthorizeSovereignBuyback(db, "US", citizenId, true)).toBe(true);

    const overview = await loadSovereignBuybackOverview(db, "US", {
      characterId: treasurySecId,
      isAdmin: false,
    });
    expect(overview?.canExecute).toBe(true);
    expect(overview?.ledgerKind).toBe("resetNationalTreasuries");
  });
});
