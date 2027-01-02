import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import type { PensionScheme } from "@/lib/db/types/pensionScheme";
import {
  loadPensionHouseholds,
  payPensionHouseholds,
  sellSchemeUnitsForBenefits,
} from "./schemePayments";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/financialTxLog/emit", () => ({ emitTx: vi.fn() }));

const schemeId = new ObjectId();
const fundId = new ObjectId();
const now = new Date("2026-10-31T12:00:00Z");
const context = { turn: 9, now, receiptRate: 1, txThresholds: {} as never, turnLengthMinutes: 60 };
const scheme = {
  _id: schemeId,
  countryId: "UK",
  unionName: "Test Workers",
  assetsAnchor: 0,
} as unknown as PensionScheme;

let memory: ReturnType<typeof createTransactionalMemoryDb>["memory"];
let db: Db;
beforeEach(() => {
  memory = createTransactionalMemoryDb().memory;
  db = memory as unknown as Db;
  memory.seed("gameState", [{ _id: "current", worldEpochId: "world" }]);
  memory.seed("pensionSchemes", [{ ...scheme }]);
  memory.seed("indexFunds", [
    {
      _id: fundId,
      name: "Broad",
      slug: "broad",
      anchorCurrencyCode: "USD",
      quotedNav: 10,
      unitSupply: 1_000,
      cashAnchor: 100_000,
    },
  ]);
  memory.seed("indexFundPositions", [
    {
      _id: new ObjectId(),
      holderKind: "pension_scheme",
      pensionSchemeId: schemeId,
      fundId,
      units: 500,
    },
  ]);
  const wallet = (id: string, stateId: string, worldEpoch = "world") => ({
    _id: id,
    kind: "households",
    worldEpoch,
    countryId: "UK",
    stateId,
    currency: "GBP",
    cash: 0,
  });
  memory.seed("producerEconomyAccounts", [
    wallet("a", "A"),
    wallet("b", "B"),
    wallet("old", "A", "earlier"),
  ]);
  memory.seed("states", [
    { _id: "A", countryId: "UK", population: 3 },
    { _id: "B", countryId: "UK", population: 1 },
  ]);
});

const only = (name: string) => memory.collection(name).docs[0];

describe("sellSchemeUnitsForBenefits", () => {
  it("moves the same money out of the fund and into the scheme", async () => {
    const raised = await sellSchemeUnitsForBenefits(db, scheme, 100, context);
    expect(raised).toBe(800);
    expect(only("indexFunds")).toMatchObject({ cashAnchor: 99_200, unitSupply: 920 });
    expect(only("indexFundPositions").units).toBe(420);
    expect(only("pensionSchemes").assetsAnchor).toBe(800);
    expect(memory.collection("indexFundTransactions").docs).toHaveLength(1);
  });

  it("leaves a scheme with a purchase in flight alone", async () => {
    const buying = { ...scheme, pendingInvestment: {} } as unknown as PensionScheme;
    expect(await sellSchemeUnitsForBenefits(db, buying, 100, context)).toBe(0);
    expect(only("indexFundPositions").units).toBe(500);
  });
});

describe("payPensionHouseholds", () => {
  it("pays this world's wallets by population, in local currency, with a balanced entry", async () => {
    const households = await loadPensionHouseholds(db, ["UK"], new Map([["GBP", 2]]));
    await payPensionHouseholds(db, scheme, 100, households.get("UK"), context);
    const cash = memory.collection("producerEconomyAccounts").docs.map((row) => row.cash);
    expect(cash).toEqual([150, 50, 0]);
    const legs = only("ledgerEntries").legs as { amount: number; anchorAmount: number }[];
    expect(legs.reduce((sum, leg) => sum + leg.amount, 0)).toBe(0);
    expect(legs.reduce((sum, leg) => sum + leg.anchorAmount, 0)).toBe(0);
  });

  it("writes nothing for a country without household wallets", async () => {
    await payPensionHouseholds(db, scheme, 100, undefined, context);
    expect(memory.collection("ledgerEntries").docs).toHaveLength(0);
  });
});
