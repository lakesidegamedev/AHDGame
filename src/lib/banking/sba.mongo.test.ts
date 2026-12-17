import { describe, beforeAll, afterAll, it, expect, vi } from "vitest";
import { ObjectId, type Db, type CommandStartedEvent } from "mongodb";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
  type IsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { notifySbaEligibility } from "./sbaNotifications";
import { loadBorrowerSnapshot } from "./lending";
import { loadSbaOffer } from "./sbaOffer";
import { resolveSourceLink } from "@/lib/inbox/sourceLink";
import { changeSba, quoteSba } from "./sbaLine";
import { serviceSba } from "./sbaTurn";
import { perTurnInterestOn } from "./rules/loans";
import { getBankId } from "@/lib/centralBank/helpers";
import { getCountryIdForCurrency } from "@/lib/constants/currencies";
vi.mock("./corporateUnderwritingLoader", () => ({
  loadCorporateUnderwritingMetrics: async () => ({
    netBookEquity: 10000,
    equityCap: 12500,
    existingTotalDebt: 0,
    otherDebtServicePerTurn: 0,
  }),
}));
vi.mock("@/lib/currency/corporationCapital", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/currency/corporationCapital")>()),
  loadFxRatesByCurrency: async () => new Map([["USD", 1]]),
  loadValuationFxRates: async () => new Map([["USD", 1]]),
}));
vi.mock("@/lib/mechanicalLaws/levels", () => ({
  getMechanicalLawLevels: async () => ({ smallBusinessLending: 4 }),
  getMechanicalLawLevelsByCountry: async () => new Map([["US", { smallBusinessLending: 4 }]]),
}));
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTx: vi.fn(),
  emitTxBulk: vi.fn(),
  loadTxThresholds: async () => ({}),
}));
describe.runIf(REAL_MONGO_ENABLED)("SBA settlement", () => {
  let fixture: IsolatedMongod;
  let db: Db;
  beforeAll(async () => {
    fixture = await startIsolatedMongod("ahd-sba-", {
      replicaSet: "sba",
      monitorCommands: true,
    });
    await fixture.client.db("admin").command({
      replSetInitiate: {
        _id: "sba",
        members: [{ _id: 0, host: new URL(fixture.uri).host }],
      },
    });
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if ((await fixture.client.db("admin").command({ hello: 1 })).isWritablePrimary) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    db = fixture.db;
  }, 45000);
  afterAll(async () => {
    if (fixture) await stopIsolatedMongod(fixture);
  }, 20000);
  it("serializes concurrent draws, reconciles both books once and permits repayment after ineligibility", async () => {
    const id = new ObjectId(),
      bank = new ObjectId(),
      authority = getBankId(getCountryIdForCurrency("USD"));
    const firms = db.collection("corporations"),
      loans = db.collection("bankLoans");
    await firms.insertOne({
      _id: id,
      name: "Sample",
      ceoType: "character",
      ceoId: new ObjectId(),
      userId: new ObjectId(),
      sequentialId: 75,
      sharePrice: 1,
      totalShares: 1000,
      countryId: "US",
      liquidCurrencyCode: "USD",
      liquidCapital: 50,
    });
    await db
      .collection("corporateSectors")
      .insertOne({ corporationId: id, countryId: "US", sectorType: "steel", revenue: 0 });
    const cb = db.collection<{
      _id: string;
      primeRate: number;
      sbaOutstanding?: number;
      reserveBalance?: number;
    }>("centralBanks");
    await cb.insertOne({ _id: authority, primeRate: 5 });
    const peer = new ObjectId();
    await firms.insertOne({
      _id: peer,
      ceoType: "character",
      countryId: "US",
      sharePrice: 2,
      totalShares: 1000,
    });
    const company = await db
      .collection<import("@/lib/db/types/corporation").Corporation>("corporations")
      .findOne({ _id: id });
    expect(await loadSbaOffer(db, company!, "USD", 5)).toMatchObject({ relief: 4, multiplier: 2 });
    const quote = await quoteSba(db, { ...company!, sharePrice: 20, totalShares: 10_000_000 }, 5, {
      offer: await loadSbaOffer(db, company!, "USD", 5),
      income: 500_000,
      metrics: {
        netBookEquity: 6_000_000,
        equityCap: 12_000_000,
        existingTotalDebt: 0,
        otherDebtServicePerTurn: 0,
      },
    });
    expect(quote).toMatchObject({ available: 10_000_000, drawn: 0, currency: "USD" });
    expect(await notifySbaEligibility(db, 5)).toBe(1);
    const notification = await db
      .collection("notifications")
      .findOne({ type: "corp_sba_available" });
    expect(notification?.metadata.recipientCharacterId).toBe(String(company!.ceoId));
    expect(resolveSourceLink("corp_sba_available", notification?.metadata)?.href).toBe(
      "/corporation/75?tab=finance&sub=credit#sba-credit"
    );
    await db.collection("notifications").deleteMany({});
    expect(await notifySbaEligibility(db, 5)).toBe(0);
    const draw = { action: "draw", amount: 300, rate: 4.5, version: 0, turn: 5 } as const;
    const lineLookups: string[] = [];
    const trace = (event: CommandStartedEvent) => {
      const { find, filter } = event.command;
      if (find === "bankLoans" && id.equals(filter?._id))
        lineLookups.push(filter.sbaLine === true ? "quote" : "authorize");
    };
    fixture.client.on("commandStarted", trace);
    const results = await Promise.all(
      [1, 2].map(() => changeSba(db, id, 5, () => true, draw))
    ).finally(() => fixture.client.off("commandStarted", trace));
    // A retried transaction must read again. A quote inside that attempt already has the line.
    expect(lineLookups.length).toBeGreaterThanOrEqual(2);
    expect(lineLookups).not.toContain("quote");
    expect(results.filter((x) => "amount" in x)).toHaveLength(1);
    expect((await firms.findOne({ _id: id }))?.liquidCapital).toBe(350);
    expect((await cb.findOne({ _id: authority }))?.sbaOutstanding).toBe(300);
    await firms.insertOne({
      _id: bank,
      bankCharter: {
        status: "active",
        currency: "USD",
        charteredTurn: 1,
        cashReserves: 20,
        lendingOffset: 2.5,
      },
    });
    const lender = await db
      .collection<import("@/lib/db/types/corporation").Corporation>("corporations")
      .findOne({ _id: bank });
    const privateQuote = () =>
      loadBorrowerSnapshot(db, lender!.bankCharter!, "USD", { type: "corporation", id }, 5, {
        lender: lender!,
      });
    expect(await privateQuote()).toMatchObject({
      snapshot: { smallBusinessRateSubsidyPp: 4, smallBusinessCreditMultiplier: 2 },
    });
    await db
      .collection<{ _id: string; treasuryCashLedgerEnabled: boolean }>("gameConfig")
      .insertOne({ _id: "default", treasuryCashLedgerEnabled: true });
    await db.collection("federalBudget").insertOne({
      countryId: "US",
      currencyCode: "USD",
      treasuryBalance: 900,
      treasuryCashLocal: 0,
    });
    await loans.insertOne({
      sbaCountry: "US",
      sbaDue: 7,
      bankCorporationId: bank,
      currency: "USD",
      charteredTurn: 1,
    });
    await serviceSba(db, 6);
    expect((await firms.findOne({ _id: bank }))?.bankCharter.cashReserves).toBe(20);
    expect((await loans.findOne({ bankCorporationId: bank }))?.sbaDue).toBe(7);
    await db
      .collection("federalBudget")
      .updateOne({ countryId: "US" }, { $set: { treasuryCashLocal: 100 } });
    await serviceSba(db, 6);
    await serviceSba(db, 6);
    expect(
      (await db.collection("federalBudget").findOne({ countryId: "US" }))?.treasuryCashLocal
    ).toBe(93);
    expect((await firms.findOne({ _id: bank }))?.bankCharter.cashReserves).toBe(27);
    expect(
      (await db.collection("federalBudget").findOne({ countryId: "US" }))?.treasuryBalance
    ).toBe(893);
    const interest = perTurnInterestOn(300, 4.5);
    expect((await cb.findOne({ _id: authority }))?.reserveBalance).toBeCloseTo(interest);
    expect((await firms.findOne({ _id: id }))?.liquidCapital).toBeCloseTo(350 - interest);
    await firms.updateOne({ _id: id }, { $set: { sharePrice: 3 } });
    expect(await loadSbaOffer(db, company!, "USD", 6)).toBeUndefined();
    expect(await privateQuote()).not.toHaveProperty("snapshot.sba");
    const next = { ...draw, version: 2, turn: 6 };
    expect(await changeSba(db, id, 6, () => true, next)).toHaveProperty("error");
    expect(await changeSba(db, id, 6, () => true, { ...next, action: "repay" })).toMatchObject({
      outstanding: 0,
    });
    expect((await cb.findOne({ _id: authority }))?.sbaOutstanding).toBe(0);
    expect((await firms.findOne({ _id: id }))?.liquidCapital).toBeCloseTo(50 - interest);
  }, 30000);
});
