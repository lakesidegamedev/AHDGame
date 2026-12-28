import type { Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

vi.mock("@/lib/wireEvent", () => ({ logWireEvent: vi.fn() }));
vi.mock("@/lib/db/withAtomicResult", () => ({
  withAtomicResult: async (db: unknown, work: (db: unknown) => Promise<unknown>) => work(db),
}));
vi.mock("@/lib/turn/ensureFederalBudget", () => ({
  ensureFederalBudget: async (db: Db, countryId: string) =>
    db.collection("federalBudget").findOne({ countryId }),
}));
vi.mock("@/lib/nationalization/treasuryLedger", () => ({
  loadTreasuryCashContext: async () => null,
  resolveTreasuryCashOptions: async () => ({}),
  witnessTreasuryCash: vi.fn(),
}));

import { convertLocal } from "@/lib/internationalOrganizations/organizationFund";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { executeLendLeaseTransfer } from "./lendLease";

async function world(cash: number): Promise<Db> {
  const db = createInMemoryDb() as unknown as Db;
  await db.collection("federalBudget").insertMany(
    ["JP", "UKR"].map((countryId) => ({
      countryId,
      gdp: 1e15,
      treasuryBalance: cash,
      defenseAppropriation: { balance: 100, accruedThroughTurn: 1, arrearsRatio: 0 },
    }))
  );
  return db;
}
const send = (db: Db, purpose: "materiel_support" | "expeditionary_grant") =>
  executeLendLeaseTransfer(db, {
    fromCountry: "JP" as never,
    toCountry: "UKR" as never,
    amountAnchor: 1_000_000,
    purpose,
    note: "Support",
    actorId: "a",
    actorName: "Donor",
    currentTurn: 5,
  });
const budget = (db: Db, countryId: string) =>
  db.collection("federalBudget").findOne({ countryId }) as Promise<{
    treasuryBalance: number;
    defenseAppropriation: { balance: number };
  } | null>;

describe("executeLendLeaseTransfer", () => {
  it("charges and pays each side in its own currency, arms money to defence", async () => {
    const db = await world(1e12);
    const preset = await loadWorldPreset(db);
    const debit = convertLocal("US", "JP" as never, 1_000_000, preset);
    const credit = convertLocal("JP" as never, "UKR" as never, debit, preset);
    expect(debit).not.toBe(credit);
    expect(await send(db, "materiel_support")).toMatchObject({
      ok: true,
      transfer: { debitedLocal: debit, creditedLocal: credit },
    });
    expect((await budget(db, "JP"))?.treasuryBalance).toBe(1e12 - debit);
    const recipient = await budget(db, "UKR");
    expect(recipient?.treasuryBalance).toBe(1e12);
    expect(recipient?.defenseAppropriation.balance).toBe(100 + credit);
  });

  it("pays general aid into the treasury", async () => {
    const db = await world(1e12);
    await send(db, "expeditionary_grant");
    expect((await budget(db, "UKR"))?.treasuryBalance).toBeGreaterThan(1e12);
  });

  it("moves nothing when the donor cannot cover it", async () => {
    const db = await world(10);
    expect(await send(db, "materiel_support")).toMatchObject({ ok: false });
    expect((await budget(db, "JP"))?.treasuryBalance).toBe(10);
    expect((await budget(db, "UKR"))?.defenseAppropriation.balance).toBe(100);
  });
});
